// Task #29058: the Queues History view's words and shapes: how a run ended, the columns (a Member column only when a run went to a pool's computer), and the one line each empty case says. jsdom, no network.
import assert from 'node:assert/strict';
import { installDom, importUi } from './helpers/jsdom_env.mjs';
installDom({ mode: 'local' });
const QH = await importUi('queue_history');

const run = (kind, why = '', extra = {}) => ({ ended_at: new Date(Date.now() - 120000).toISOString(), kind, why, resource: 'heavy', agent: 'A', task_id: 5, wait_ms: 3000, hold_ms: 90000, renews: 0, ...extra });
assert.deepEqual(QH.outcome(run('released', 'idle')), ['Released', 'ok']);
assert.deepEqual(QH.outcome(run('expired', 'lease ran out')), ['Lease expired', 'bad']);
assert.deepEqual(QH.outcome(run('kicked', 'by the Operator')), ['Kicked', 'bad']);
assert.deepEqual(QH.outcome(run('gone', 'run ended')), ['Call ended', 'warn']);
assert.deepEqual(QH.outcome(run('released', 'run ended')), ['Call ended', 'warn'], 'a release the call ended is a call that ended');
assert.deepEqual(QH.outcome(run('cancelled', 'away')), ['Left the line', 'warn']);
assert.deepEqual(QH.outcome(run('released', 'unhealthy computer')), ['Unhealthy', 'bad']);

assert.equal(QH.historyUrl(''), '/api/resources/history?limit=100');
assert.equal(QH.historyUrl('mac heavy'), '/api/resources/history?limit=100&resource=mac%20heavy', 'the name is escaped');

const plain = QH.historyRows([run('released'), run('expired')]);
assert.deepEqual(plain.head, ['Time', 'Agent', 'Resource', 'Task', 'Waited', 'Held', 'Outcome'], 'no Member column when no run went to a pool\'s computer');
assert.deepEqual(plain.right, [4, 5]);
const pooled = QH.historyRows([run('released', '', { member: 'mini' }), run('released')]);
assert.deepEqual(pooled.head.slice(2, 5), ['Resource', 'Member', 'Task']);
assert.deepEqual(pooled.right, [5, 6]);
assert.equal(pooled.rows[1][3], '—', 'a run on a plain resource has no member');
assert.equal(QH.historyRows([run('released', '', { task_id: 0 })]).rows[0][3], '—', 'no task is a dash');
assert.equal(pooled.rows[0][4], '#5');
assert.equal(pooled.rows[0][5], '3 s'); assert.equal(pooled.rows[0][6], '2 min');
assert.equal(pooled.rows[0][7].textContent, 'Released');

const panel = o => QH.historyPanel({ resource: '', runs: [], loading: false, error: false, other: '', onRefresh: () => {}, ...o });
const said = n => n.querySelector('.empty-state')?.textContent || '';
assert.match(said(panel({ runs: [] })), /No run has ended yet\./);
assert.match(said(panel({ resource: 'heavy', runs: [] })), /No run on heavy has ended yet\./);
assert.match(said(panel({ runs: null })), /Loading history/);
assert.match(said(panel({ error: true })), /could not be read.*Refresh/);
assert.match(said(panel({ other: 'epoch' })), /epoch’s runs are kept on that computer/);
assert.equal(panel({ runs: [run('released')] }).querySelector('.empty-state'), null, 'runs: a table, no empty line');
assert.ok(panel({ runs: [run('released')] }).querySelector('table, [role="table"], .dt-table'), 'the rows are a table');
let pressed = 0;
const p = panel({ onRefresh: () => pressed++ }), b = p.querySelector('#queue-history-refresh');
b.click(); assert.equal(pressed, 1, 'Refresh reads again');
assert.equal(panel({ loading: true }).querySelector('#queue-history-refresh').disabled, true, 'Refresh waits for the read in flight');
console.log('PASS queue history words and shapes');
