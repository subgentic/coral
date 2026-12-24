// The pure parts of the Queues tab's Task pools (task #29055): a pool's key and address, the sidebar's rows, the counts.
import assert from 'node:assert/strict';
import { poolKey, queryOfKey, keyOfQuery, idleCount, poolNavItems, plural } from '../../coral-go/pkg/frontend/static/task_pools_data.js';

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
assert.deepEqual(rows.map(r => r.key), ['pool:coral-go-team@3', 'pool:coral-go-team@0', 'pool:Web%20app@9']);
assert.deepEqual(rows.map(r => r.label), ['Backend', 'Team', 'Frontend']);
assert.deepEqual(rows.map(r => r.sub), ['coral-go-team · 5 agents', 'coral-go-team · 1 agent', 'Web app · 0 agents'], 'team name and member count');
assert.deepEqual(rows.map(r => r.count), ['3 waiting', undefined, undefined], 'a badge only when ready tasks wait');
assert.ok(rows.every(r => r.icon === 'groups'));
assert.match(rows[0].words, /Backend, coral-go-team · 5 agents, 3 waiting/, 'spoken name says who waits');
assert.equal(poolNavItems([pool('t', 1, 'P', { queued_count: 1 })])[0].count, '1 waiting');
assert.equal(plural(1, 'agent'), '1 agent'); assert.equal(plural(0, 'agent'), '0 agents');

console.log('task_pools_data: ok');
