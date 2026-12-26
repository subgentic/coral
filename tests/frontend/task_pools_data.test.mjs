// The pure parts of the Queues tab's Task pools (task #29055): a pool's key and address, the sidebar's rows, the counts.
import assert from 'node:assert/strict';
import { poolKey, queryOfKey, keyOfQuery, idleCount, poolNavItems, plural, liveCount, poolTitle, agentsWords, isQuiet } from '../../coral-go/pkg/frontend/static/task_pools_data.js';

const pool = (board, id, name, over = {}) => ({ board, id, name, builtin: false, members: [], queued_tasks: [], queued_count: 0, parked_count: 0, in_progress_count: 0, ...over });

// the key and the address round-trip, including a team name with a slash, a space and an @
for (const board of ['coral-go-team', 'Web app', 'a/b', 'me@home', 'Ünïcode team']) {
    const key = poolKey(pool(board, 7, 'Backend'));
    assert.equal(keyOfQuery(queryOfKey(key).replace('?task_pool=', '').split('/').map(decodeURIComponent).join('/')), key, `${board}: the key survives its address`);
    assert.equal(queryOfKey(key), `?task_pool=${encodeURIComponent(board)}/7`, `${board}: the address`);
}
assert.equal(keyOfQuery('coral-go-team/3'), 'coral-go-team@3');
assert.equal(keyOfQuery('coral-go-team/0'), 'coral-go-team@0', 'the built-in pool of a team with no row yet is 0');
for (const bad of ['', null, undefined, 'x', '/3', 'team/', 'team/abc', 'team/-1', 'team/1.5']) assert.equal(keyOfQuery(bad), '', `not an address: ${bad}`);
for (const bad of ['', null, undefined, 'x', '@3']) assert.equal(queryOfKey(bad), '', `not a key: ${bad}`);
assert.equal(queryOfKey('%E0%A4%A@3'), '', 'a key that does not decode gives no address, not an exception');

// idle count: only members whose state is idle
assert.equal(idleCount(pool('t', 1, 'P', { members: [{ state: 'idle' }, { state: 'working' }, { state: 'idle' }, { state: 'sleeping' }, { state: 'offline' }] })), 2);
assert.equal(idleCount(pool('t', 1, 'P')), 0);
assert.equal(idleCount({}), 0);

// sidebar rows: name, "team · N agents", a badge only when ready tasks wait
assert.deepEqual(poolNavItems(null), []);
assert.deepEqual(poolNavItems([]), []);
const rows = poolNavItems([
    pool('coral-go-team', 3, 'Backend', { members: [{ name: 'A' }, { name: 'B' }, { name: 'C' }, { name: 'D' }, { name: 'E' }], queued_count: 3 }),
    pool('coral-go-team', 0, 'Team', { builtin: true, members: [{ name: 'A' }] }),
    pool('Web app', 9, 'Frontend', { members: [] }),
]);
assert.deepEqual(rows.map(r => r.key), ['pool:coral-go-team@3', 'pool:coral-go-team@0', 'pool:Web%20app@9'], 'pools in use first, the quiet one last');
assert.deepEqual(rows.map(r => r.label), ['Backend', 'coral-go-team', 'Frontend'], 'the built-in Team pool is named for its team, not "Team" on every row (task #29339)');
assert.deepEqual(rows.map(r => r.sub), ['coral-go-team · 5 agents', 'Everyone on the team · 1 agent', 'Web app · 0 agents'], 'what it is and how many agents');
assert.deepEqual(rows.map(r => r.count), ['3 waiting', undefined, undefined], 'a badge only when ready tasks wait');
assert.deepEqual(rows.map(r => r.quiet), [false, false, true], 'a pool with no agent and nothing waiting is quiet');
assert.ok(rows.every(r => r.icon === 'groups'));
assert.match(rows[0].words, /Backend, coral-go-team · 5 agents, 3 waiting/, 'spoken name says who waits');

// task #29339: an offline seat (archived or ended session) is not an agent; the count says so
const mixed = pool('t', 1, 'P', { members: [{ state: 'working' }, { state: 'sleeping' }, { state: 'offline' }, { state: 'offline' }] });
assert.equal(liveCount(mixed), 2); assert.equal(liveCount(pool('t', 1, 'P')), 0);
assert.equal(agentsWords(mixed), '2 agents · 2 offline'); assert.equal(agentsWords(pool('t', 1, 'P', { members: [{ state: 'idle' }] })), '1 agent');
assert.equal(poolTitle(pool('coral-hub', 0, 'Team', { builtin: true })), 'coral-hub'); assert.equal(poolTitle(pool('coral-hub', 4, 'Backend')), 'Backend');
// quiet: nobody there, nothing waiting, parked or in progress; any one of them keeps a pool in the list
assert.equal(isQuiet(pool('t', 1, 'P', { members: [{ state: 'offline' }] })), true, 'only offline seats');
for (const over of [{ members: [{ state: 'sleeping' }] }, { queued_count: 1 }, { parked_count: 1 }, { in_progress_count: 1 }]) assert.equal(isQuiet(pool('t', 1, 'P', over)), false);
const folded = poolNavItems([pool('a', 0, 'Team', { builtin: true }), pool('b', 0, 'Team', { builtin: true, members: [{ state: 'idle' }] }), pool('c', 2, 'Ops', { queued_count: 2 })]);
assert.deepEqual(folded.map(r => r.label), ['b', 'Ops', 'a'], 'active teams first, in order; the quiet team after');
assert.equal(poolNavItems([pool('t', 1, 'P', { queued_count: 1 })])[0].count, '1 waiting');
assert.equal(plural(1, 'agent'), '1 agent'); assert.equal(plural(0, 'agent'), '0 agents');

console.log('task_pools_data: ok');

const { pickupSummary, pickupStatus, pickupDuration } = await import('../../coral-go/pkg/frontend/static/task_pools_data.js');
assert.equal(pickupSummary({}), '');
assert.equal(pickupSummary({ picked_up_count: 3, completed_count: 1 }), '3 picked up · 1 done');
assert.equal(pickupSummary({ picked_up_count: 5, completed_count: 2, failed_count: 1 }), '5 picked up · 2 done · 1 failed');
assert.deepEqual(['completed', 'review_pending', 'in_progress', 'cancelled', 'pending'].map(status => pickupStatus({ status })), ['Done', 'In review', 'In progress', 'Cancelled', 'Pending']);
assert.equal(pickupStatus({status:'completed', outcome:'failed'}), 'Failed');
assert.equal(pickupDuration({picked_up_at:'2026-01-01T01:00:00Z', completed_at:'2026-01-01T01:12:00Z'}), '12m');
assert.equal(pickupDuration({}), '');
