// Task #29014 (the Operator's screenshots, 2026-12-24): a pool read "0 of 3 in use" while its computer had two holds, "All resources" counted every waiter once per name that shares its slots (48 for 12),
// and the same 12 rows were drawn under each of three pools and the computer. Stubbed fetch, jsdom.
import assert from 'node:assert/strict';
import { installDom, importUi } from './helpers/jsdom_env.mjs';
installDom({ mode: 'local' });
const AQ = await importUi('automations_queue');
const QT = await importUi('queue_tab');

const soon = new Date(Date.now() + 600e3).toISOString(), ago = new Date(Date.now() - 120e3).toISOString();
const hold = (id, agent, member = '') => ({ id, agent, note: '', task: 7, project: 'alpha', lease_until: soon, enqueued_at: ago, ...(member ? { member } : {}) });
const wait = (id, agent, resource) => ({ id, agent, note: '', task: 8, project: 'alpha', place: id - 10, enqueued_at: ago, resource });
const line = [wait(11, 'Waiter A', 'pool-a'), wait(12, 'Waiter B', 'pool-b'), wait(13, 'Waiter C', 'pool-a')]; // on the one line of every name that shares the computer's slots
const resources = [
    { name: 'mini', slots: 2, held: 2, machine: 'mini', holders: [hold(1, 'Holder One'), hold(2, 'Holder Two')], queue: line },
    { name: 'pool-a', slots: 2, held: 2, members: ['mini'], holders: [], queue: line },
    { name: 'pool-b', slots: 2, held: 2, members: ['mini'], holders: [], queue: line },
];
globalThis.fetch = window.fetch = async url => new Response(String(url) === '/api/resources' ? JSON.stringify({ resources }) : '{}', { status: 200, headers: { 'content-type': 'application/json' } });
const until = async f => { for (let i = 0; i < 300 && !f(); i++) await new Promise(r => setTimeout(r, 10)); };
QT.showQueueTab();
await until(() => AQ.queueResources().length === 3);

// every resource's table: each entry once, under the resource it claimed; the heading's numbers are the rows'
const all = AQ.queueItems('');
const waiting = all.filter(r => r.state === 'waiting');
assert.deepEqual(waiting.map(r => r.id).sort(), [11, 12, 13], 'each waiting entry is one row in All resources');
assert.deepEqual(waiting.filter(r => r.resource === 'pool-a').map(r => r.agent).sort(), ['Waiter A', 'Waiter C']);
assert.deepEqual(waiting.filter(r => r.resource === 'pool-b').map(r => r.agent), ['Waiter B']);
assert.equal(waiting.filter(r => r.resource === 'mini').length, 0, 'the computer shows the entries that claimed it, not the pools\'');
assert.equal(AQ.resourceWords(all.find(r => r.resource === 'pool-a')), 'pool-a: 2 of 2 in use, 2 waiting', 'a pool counts the holds on its computers, and the entries shown');
assert.equal(AQ.resourceWords(all.find(r => r.resource === 'mini' && r.state === 'holding')), 'mini: 2 of 2 in use, on mini');
assert.equal(all.filter(r => r.state === 'holding').length, 2, 'each hold is one row');

// a resource's own view keeps its whole line; a pool's also lists the holds on its computers, saying which
assert.equal(AQ.queueItems('mini').filter(r => r.resource === 'mini' && r.state === 'waiting').length, 3, "the computer's own view has the whole line");
const poolHolds = AQ.queueItems('pool-a').filter(r => r.resource === 'pool-a' && r.state === 'holding');
assert.deepEqual(poolHolds.map(r => [r.agent, r.member]), [['Holder One', 'mini'], ['Holder Two', 'mini']]);

// the sidebar: All resources counts each entry once
const nav = document.body.textContent;
assert.ok(/All resources[\s\S]{0,40}3 waiting/.test(nav), '3 waiting, not 9: ' + nav.replace(/\s+/g, ' ').slice(0, 300));
console.log('queue_all_resources: ok');
