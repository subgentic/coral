// The Analytics page's one Period (task #24395): the presets and a Custom range of days, what is stored and its fallback to Last 30 days, the range in words, the local day bounds a read sends,
// and a route's own preset word beside from and to. Pure, with jsdom's localStorage.
import assert from 'node:assert/strict';
import test from 'node:test';
import { installDom, importUi } from './helpers/jsdom_env.mjs';
const dom = installDom({ mode: 'local' });
const P = await importUi('analytics_period');
const fresh = raw => { if (raw === undefined) localStorage.removeItem(P.PERIOD_KEY); else localStorage.setItem(P.PERIOD_KEY, raw); return P.period(); };

test('nothing stored is Last 24 hours; a valid stored period is kept; anything else falls back to Last 30 days', () => {
    assert.deepEqual(fresh(undefined), { key: 'day' });
    assert.deepEqual(fresh(JSON.stringify({ key: 'quarter' })), { key: 'quarter' });
    assert.deepEqual(fresh(JSON.stringify({ key: 'custom', from: '2026-11-03', to: '2026-12-01' })), { key: 'custom', from: '2026-11-03', to: '2026-12-01' });
    for (const bad of ['{', '"week"', JSON.stringify({ key: 'hour' }), JSON.stringify({ key: 'custom', from: '2026-12-04', to: '2026-11-03' }), JSON.stringify({ key: 'custom', from: '2026-02-30', to: '2026-03-01' }), JSON.stringify({ key: 'custom', from: '2999-01-01', to: '2999-01-02' }), JSON.stringify({ key: 'toString' })])
        assert.deepEqual(fresh(bad), { key: 'month' }, bad);
});

test('choosing a period stores it; an invalid one changes nothing', () => {
    fresh(undefined);
    assert.equal(P.setPeriod({ key: 'fortnight' }), true);
    assert.equal(localStorage.getItem(P.PERIOD_KEY), JSON.stringify({ key: 'fortnight' }));
    assert.equal(P.setPeriod({ key: 'custom', from: '2026-11-10', to: '2026-11-03' }), false, 'From after To');
    assert.deepEqual(P.period(), { key: 'fortnight' });
    assert.deepEqual(JSON.parse(localStorage.getItem(P.PERIOD_KEY)), { key: 'fortnight' }, 'a reload reads it back from the store');
});

test('a Custom range: From on or before To, no day after today, at most a year', () => {
    const today = '2026-12-04';
    assert.equal(P.customProblem('2026-11-03', '2026-12-04', today), '');
    assert.equal(P.customProblem('2026-12-04', '2026-12-04', today), '', 'one day');
    assert.equal(P.customProblem('', '2026-12-04', today), 'Choose a From and a To day.');
    assert.equal(P.customProblem('2026-12-05', '2026-12-04', today), 'From must be on or before To.');
    assert.equal(P.customProblem('2026-12-01', '2026-12-05', today), 'To cannot be after today.');
    assert.equal(P.customProblem('2025-12-03', '2026-12-04', today), 'A range is at most a year.', '367 days, both ends counted');
    assert.equal(P.customProblem('2025-12-04', '2026-12-04', today), '', '366 days (a year and its last day) is the most');
});

test('the range in words: "Nov 3 to Dec 4", a year when it is not this one or the two differ', () => {
    assert.equal(P.rangeWords('2026-11-03', '2026-12-04', '2026-12-04'), 'Nov 3 to Dec 4');
    assert.equal(P.rangeWords('2026-12-04', '2026-12-04', '2026-12-04'), 'Dec 4');
    assert.equal(P.rangeWords('2025-12-20', '2026-01-05', '2026-01-10'), 'Dec 20, 2025 to Jan 5, 2026');
    assert.equal(P.rangeWords('2025-03-01', '2025-03-09', '2026-01-10'), 'Mar 1 to Mar 9, 2025');
    assert.equal(P.periodLabel({ key: 'week' }), 'Last 7 days');
});

test('a Custom range reads its local day bounds with the person\'s offset; a preset ends at the next whole minute', () => {
    const p = { key: 'custom', from: '2026-11-03', to: '2026-11-05' };
    const w = P.periodWindow(p, Date.parse('2026-12-04T12:00:00Z'));
    assert.equal(w.days, 3); assert.equal(w.custom, true); assert.equal(w.interval, '1d'); assert.equal(w.label, 'Nov 3 to Nov 5');
    assert.equal(w.fromMs, new Date(2026, 10, 3).getTime(), 'from: the first day\'s local midnight');
    assert.equal(w.toMs, new Date(2026, 10, 6).getTime(), 'to: the midnight after the last day');
    const q = new URLSearchParams(P.fromTo(w));
    assert.match(q.get('from'), /^2026-11-03T00:00:00[+-]\d{2}:\d{2}$/);
    assert.match(q.get('to'), /^2026-11-06T00:00:00[+-]\d{2}:\d{2}$/);
    assert.equal(Date.parse(q.get('from')), w.fromMs);
    assert.equal(P.periodWindow({ key: 'custom', from: '2026-12-04', to: '2026-12-04' }, Date.parse('2026-12-04T12:00:00Z')).interval, '1h', 'one day is hourly');
    assert.equal(P.periodWindow({ key: 'custom', from: '2026-01-01', to: '2026-12-04' }, Date.parse('2026-12-04T12:00:00Z')).interval, '1w', 'past 92 days, weeks');
    const pre = P.periodWindow({ key: 'week' }, Date.parse('2026-12-04T12:00:30Z'));
    assert.equal(pre.toMs, Date.parse('2026-12-04T12:01:00Z')); assert.equal(pre.toMs - pre.fromMs, 7 * 86400000); assert.equal(pre.custom, false);
});

test('a read keeps the route\'s own word for a preset it knows, and sends from and to otherwise', () => {
    const word = (d, k) => (k === 'week' ? 'range=7d' : null);
    assert.equal(P.rangeQuery(word, { key: 'week' }), 'range=7d');
    assert.match(P.rangeQuery(word, { key: 'quarter' }), /^from=.+&to=.+$/, 'a preset the route has no word for');
    assert.match(P.rangeQuery(word, { key: 'custom', from: '2026-11-03', to: '2026-11-05' }), /^from=2026-11-03T00%3A00%3A00.+&to=2026-11-06T00%3A00%3A00/);
    assert.deepEqual(P.fromSig('custom:2026-11-03:2026-11-05'), { key: 'custom', from: '2026-11-03', to: '2026-11-05' });
    assert.deepEqual(P.fromSig('week'), { key: 'week' });
    assert.equal(P.periodSig({ key: 'custom', from: '2026-11-03', to: '2026-11-05' }), 'custom:2026-11-03:2026-11-05');
});

test('the Team is remembered beside the period', () => {
    P.saveTeam('alpha'); assert.equal(P.storedTeam(), 'alpha');
    P.saveTeam(''); assert.equal(P.storedTeam(), '');
});

test.after(() => dom.close && dom.close());
