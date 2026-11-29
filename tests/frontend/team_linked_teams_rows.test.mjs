// Task #22432 part A: the Linked teams tab draws a peer as a row of the shared library (static/team_linked_teams.js, spec v5 section 12, mock v4): the peer is the title, its computer the line under it, the
// direction (Two-way, Incoming, Outgoing) the status; no agent, no time; text stays text; at most 50. jsdom: node team_linked_teams_rows.test.mjs.
import assert from 'node:assert';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { JSDOM } from 'jsdom';

const dir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../coral-go/pkg/frontend/static');
const dom = new JSDOM('<!doctype html><body><div id="host"></div></body>', { url: 'http://127.0.0.1:8420/' });
for (const k of ['window', 'document', 'navigator', 'HTMLElement', 'HTMLInputElement', 'Element', 'Node', 'CustomEvent', 'localStorage', 'sessionStorage', 'getComputedStyle', 'CSS', 'location', 'history', 'MutationObserver']) {
    try { Object.defineProperty(globalThis, k, { value: dom.window[k], configurable: true, writable: true }); } catch { /* read-only here */ }
}
let state = {};
globalThis.fetch = async url => ({ ok: true, status: 200, json: async () => (String(url).includes('/api/cloud/status') ? { state: 'connected', hub_url: 'https://app.coralhub.dev' } : state) });
const { drawLinkedTeams } = await import(pathToFileURL(path.join(dir, 'team_linked_teams.js')).href);
const host = document.getElementById('host');
const rows = () => [...host.querySelectorAll('.ir-row')].map(r => ({ key: r.dataset.rowKey, title: r.querySelector('.ir-name')?.textContent, line: r.querySelector('.ir-context')?.textContent, status: r.querySelector('.chip')?.textContent, hasAgent: !!r.querySelector('.ir-agent button, .ir-agent .ir-agent-dot'), time: !!r.querySelector('time') }));

state = { linkable: true, links: [{ team_label: 'harbor-web', server_label: 'Mac mini' }, { team_label: 'docs', server_id: 'abc123' }], links_out: [{ team_label: 'harbor-web', server_label: 'Mac mini' }, { team_label: '<img src=x onerror=1>', server_label: 'Box' }] };
await drawLinkedTeams(host, 'alpha');
assert.deepEqual(rows().map(r => [r.title, r.line, r.status]), [['harbor-web', 'Mac mini', 'Two-way'], ['docs', 'computer abc123', 'Incoming'], ['<img src=x onerror=1>', 'Box', 'Outgoing']], 'one row a peer: both directions are Two-way');
assert.ok(rows().every(r => !r.hasAgent && !r.time), 'no agent and no time on a link row');
assert.equal(host.querySelectorAll('img').length, 0, 'a peer\'s name is text');
assert.equal(host.querySelector('.ir-list').getAttribute('aria-label'), 'Linked teams');

state = { linkable: true, links: Array.from({ length: 80 }, (_, i) => ({ team_label: `t${i}`, server_label: 'm' })) };
await drawLinkedTeams(host, 'alpha');
assert.equal(rows().length, 50, 'at most 50 are drawn');

state = { linkable: true, links: [] };
await drawLinkedTeams(host, 'alpha');
assert.equal(rows().length, 0); assert.match(host.textContent, /No linked teams yet/);
console.log('team_linked_teams_rows: ok');
