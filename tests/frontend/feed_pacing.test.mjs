// feed_pacing.js: reconnect backoff with jitter, and which feed diffs change nothing the sidebar shows.
import assert from 'node:assert/strict';
import { feedRetryDelay, isStalenessDrift, DRIFT_RENDER_MAX_AGE_MS } from '../../coral-go/pkg/frontend/static/feed_pacing.js';

// Backoff: doubles from 2 s, caps at 15 s; jitter spreads each delay over 50-100% of it.
const lo = () => 0, hi = () => 0.999999;
const caps = [1, 2, 3, 4, 5, 6, 20].map(n => feedRetryDelay(n, hi));
assert.deepEqual(caps, [2000, 4000, 8000, 15000, 15000, 15000, 15000], 'exponential, capped');
assert.deepEqual([1, 2, 3, 4].map(n => feedRetryDelay(n, lo)), [1000, 2000, 4000, 7500], 'jitter floor is half');
assert.equal(feedRetryDelay(0, hi), 2000, 'no failures counts as the first retry');
const spread = new Set(Array.from({ length: 200 }, () => feedRetryDelay(3)));
assert.ok(spread.size > 50, 'real jitter varies the delay');
for (const d of spread) assert.ok(d >= 4000 && d <= 8000, `delay ${d} within 50-100% of the 8 s step`);

// Drift: only staleness_seconds moved.
const key = s => s.server + '/' + s.session_id;
const row = (id, extra = {}) => ({ server: 's1', session_id: id, name: 'n' + id, working: false, staleness_seconds: 10, commands: { clear: '/clear' }, ...extra });
const rows = [row('a'), row('b')];
assert.equal(isStalenessDrift(rows, [row('a', { staleness_seconds: 11.5 })], key), true, 'age only');
assert.equal(isStalenessDrift(rows, [row('a', { staleness_seconds: 11 }), row('b', { staleness_seconds: 12 })], key), true, 'several rows, age only');
assert.equal(isStalenessDrift(rows, [{ server: 's1', session_id: 'a', staleness_seconds: 99 }], key), true, 'a partial row with only the age');
assert.equal(isStalenessDrift(rows, [row('a', { working: true })], key), false, 'a status flip is a change');
assert.equal(isStalenessDrift(rows, [row('a', { staleness_seconds: 12, summary: 'x' })], key), false, 'a new field is a change');
assert.equal(isStalenessDrift(rows, [row('a', { commands: { clear: '/other' } })], key), false, 'a nested change is a change');
assert.equal(isStalenessDrift(rows, [row('c')], key), false, 'a new session is a change');
// A field-level diff (#3281) is still drift when only the age moved: the _partial marker is not a field.
assert.equal(isStalenessDrift(rows, [{ _partial: true, server: 's1', session_id: 'a', name: 'na', staleness_seconds: 14 }], key), true, 'a partial age-only row is drift');
assert.equal(isStalenessDrift(rows, [{ _partial: true, server: 's1', session_id: 'a', working: true, staleness_seconds: 14 }], key), false, 'a partial row with a real change is a change');
assert.equal(isStalenessDrift(rows, [row('a', { staleness_seconds: 12 }), row('c')], key), false, 'one real change among drifting rows');
assert.equal(isStalenessDrift(rows, [], key), false, 'nothing changed is not a drift to skip on (no diff)');
assert.equal(isStalenessDrift(rows, undefined, key), false);
assert.equal(isStalenessDrift(undefined, [row('a')], key), false, 'no rows yet');
assert.equal(DRIFT_RENDER_MAX_AGE_MS, 10000, 'the sidebar is re-rendered at least every 10 s');

import { installDom, importUi } from './helpers/jsdom_env.mjs';
import feedMergeCase from './helpers/feed_merge_case.js';
installDom({ mode: 'local' });
const { state } = await importUi('state');
const ws = await importUi('websocket');
const { teamActivity } = await importUi('team_activity');
for (const size of [144, 1000]) {
    const result = feedMergeCase(state, ws, teamActivity, size);
    assert.deepEqual(result.actual, result.expected);
    assert.deepEqual(result.actualTeams, result.expectedTeams);
    console.log(size, 'updates, identity reads', result.reads);
    assert.ok(result.reads <= 8 * size, size + ' updates read old identities ' + result.reads + ' times');
}
// Silence-clock transitions (starting -> false, not_started -> true at 25 s) must not wake idle agent polls (#29546),
// while real activity (staleness dropping or working flipping) must still dispatch coral:agent-feed-moved (#27521).
{
    let moves = 0;
    document.addEventListener('coral:agent-feed-moved', () => { moves++; });
    const base = { server: 'local', session_id: 'idle-wake-1', name: 'idle-wake', agent_type: 'claude', working: false, starting: true, not_started: false, staleness_seconds: 24 };
    state.currentSession = { type: 'live', session_id: 'idle-wake-1', name: 'idle-wake', server: 'local' };
    state.liveSessions = [base];
    ws.handleCoralMessage({ type: 'coral_update', sessions: [base] });
    moves = 0;
    ws.handleCoralMessage({ type: 'coral_update', sessions: [{ ...base, starting: false, not_started: true, staleness_seconds: 29 }] });
    assert.equal(moves, 0, 'not_started/starting silence-clock flip does not wake backed-off polls');
    ws.handleCoralMessage({ type: 'coral_update', sessions: [{ ...base, starting: false, not_started: false, staleness_seconds: 901 }] });
    assert.equal(moves, 0, 'not_started 15-min window expiry does not wake backed-off polls');
    ws.handleCoralMessage({ type: 'coral_update', sessions: [{ ...base, starting: false, not_started: false, staleness_seconds: 1 }] });
    assert.equal(moves, 1, 'staleness drop wakes backed-off polls');
    ws.handleCoralMessage({ type: 'coral_update', sessions: [{ ...base, working: true, starting: false, not_started: false, staleness_seconds: 1 }] });
    assert.equal(moves, 2, 'working state change wakes backed-off polls');
}
console.log('feed_pacing.test.mjs: ok');
