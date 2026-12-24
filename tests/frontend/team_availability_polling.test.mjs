// Team availability polling: one /status in flight per team, throttle measured
// from completion with latency backoff, hidden tabs skipped, change detection.
// Run: node team_availability_polling.test.mjs
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { installDom, importUi } from './helpers/jsdom_env.mjs';

installDom();
const realNow = Date.now;
let now = realNow();
Date.now = () => now;

let calls = 0;
let release = [];
let payload = { agents: [{ session_id: 's1', name: 'Dev', availability: 'available' }] };
let fail = false;
let sent = []; // the If-None-Match of each request
globalThis.fetch = window.fetch = (url, opts = {}) => {
    assert.match(String(url), /\/api\/board\/[^/]+\/status$/);
    calls++;
    const inm = (opts.headers && opts.headers['If-None-Match']) || '';
    sent.push(inm);
    const body = structuredClone(payload); // the server state when the request was made
    const tag = `W/"${JSON.stringify(body).length}-${JSON.stringify(body.agents.map(a => a.availability))}"`; // the server's validator: of the status itself
    return new Promise(resolve => release.push(() => resolve(fail
        ? { ok: false, status: 503, json: async () => ({}), headers: new Headers() }
        : inm === tag
            ? { ok: false, status: 304, headers: new Headers({ ETag: tag }) }
            : { ok: true, status: 200, json: async () => body, text: async () => JSON.stringify(body), headers: new Headers({ ETag: tag }) })));
};
const settle = () => { const r = release; release = []; r.forEach(f => f()); return new Promise(res => setTimeout(res, 0)); };
let hidden = false;
Object.defineProperty(document, 'hidden', { configurable: true, get: () => hidden });

const { refreshTeamAvailability, refreshTeamAvailabilityIfChanged, getCachedAgentAvailability, pollTeamAvailability } = await importUi('team_availability');

// 1. Concurrent background polls share one request; only the starter gets data.
const first = refreshTeamAvailability('alpha');
const dupes = await Promise.all([1, 2, 3, 4].map(() => refreshTeamAvailability('alpha')));
assert.equal(calls, 1, 'duplicate polls must not start another /status');
assert.deepEqual(dupes, [null, null, null, null]);
now += 3000; // the request takes 3s
await settle();
assert.equal((await first).agents[0].name, 'Dev');

// 2. Throttle runs from completion, backed off to 2x latency (6s here, > 5s).
now += 5500;
assert.equal(await refreshTeamAvailability('alpha'), null);
assert.equal(calls, 1, 'still inside max(5s, 2x3s) after completion');
now += 600;
const second = refreshTeamAvailability('alpha');
assert.equal(calls, 2, 'poll allowed once the backoff elapses');
await settle(); await second;

// 3. Other teams are independent.
const beta = refreshTeamAvailability('beta');
assert.equal(calls, 3);
await settle(); await beta;

// 4. Hidden tabs serve the cache without fetching; force still fetches.
now += 60_000;
hidden = true;
assert.equal(await refreshTeamAvailability('alpha'), null);
assert.equal(calls, 3, 'hidden tab must not poll');
const forcedHidden = refreshTeamAvailability('alpha', true);
assert.equal(calls, 4, 'explicit refresh works while hidden');
await settle(); await forcedHidden;
hidden = false;

// Inbox route startup precedes the active-tab attribute; both suppress hidden
// Agents polls, while the ordinary route below retains change detection.
const originalPath = location.pathname;
const beforeInbox = calls;
window.history.replaceState(null, '', '/inbox/needs');
assert.equal(await refreshTeamAvailabilityIfChanged('alpha'), false);
window.history.replaceState(null, '', originalPath);
document.body.dataset.navTab = 'hub-inbox';
assert.equal(await refreshTeamAvailabilityIfChanged('alpha'), false);
delete document.body.dataset.navTab;
assert.equal(calls, beforeInbox, 'Inbox route and active tab make no hidden availability read');

// 5. Change detection for the sidebar re-render.
now += 60_000;
let changed = refreshTeamAvailabilityIfChanged('alpha');
await settle();
assert.equal(await changed, false, 'same badges: no re-render');
now += 60_000;
payload = { agents: [{ session_id: 's1', name: 'Dev', availability: 'busy' }] };
changed = refreshTeamAvailabilityIfChanged('alpha');
await settle();
assert.equal(await changed, true, 'badge changed: re-render');
now += 60_000;
changed = refreshTeamAvailabilityIfChanged('alpha');
assert.equal(await refreshTeamAvailabilityIfChanged('alpha'), false, 'deduped caller reports no change');
await settle();
assert.equal(await changed, false);
const firstTeamGamma = refreshTeamAvailabilityIfChanged('gamma');
await settle();
assert.equal(await firstTeamGamma, true, 'first snapshot for a team renders');

// 6. force (team view Refresh) never joins a request in flight: that one may
// predate the change the user just made. Background polls still dedupe.
now += 60_000;
const base = calls;
const background = refreshTeamAvailability('alpha');
const fresh = refreshTeamAvailability('alpha', true);
assert.equal(calls, base + 2, 'force sends its own request');
assert.equal(await refreshTeamAvailability('alpha'), null);
assert.equal(calls, base + 2, 'background polls still skip while one is in flight');
await settle(); await background; await fresh;

// A slow background response landing after a newer forced one must not
// overwrite the cache (the sidebar would show the pre-change state).
now += 60_000;
payload = { agents: [{ session_id: 's1', name: 'Dev', availability: 'busy', reminder: true }] };
const slowBackground = refreshTeamAvailability('alpha');
const slowRelease = release; release = [];
payload = { agents: [{ session_id: 's1', name: 'Dev', availability: 'busy', reminder: false }] };
const newer = refreshTeamAvailability('alpha', true);
await settle(); await newer;          // forced (newer) response lands first
release = slowRelease; await settle(); // then the older background one
assert.equal((await slowBackground).agents[0].reminder, true, 'caller still gets its own response');
assert.equal(getCachedAgentAvailability({ session_id: 's1', name: 'Dev', board_project: 'alpha' }).reminder, false, 'older response must not overwrite newer cache');

// 7. Errors: background polls fall back to the cache and back off; force throws.
now += 60_000;
fail = true;
const failed = refreshTeamAvailability('alpha');
await settle();
assert.equal((await failed).agents[0].availability, 'busy', 'background poll serves cache on error');
const before = calls;
assert.equal(await refreshTeamAvailability('alpha'), null);
assert.equal(calls, before, 'a failed poll is throttled too');
const forcedFail = assert.rejects(refreshTeamAvailability('alpha', true), /503/);
await settle();
await forcedFail;

// 8. An unchanged status (#9337): a background poll sends the last answer's validator and a 304 hands back the data already held, the same object;
// a forced refresh sends none; a changed status comes back whole.
now += 60_000;
fail = false;
hidden = false;
payload = { agents: [{ session_id: 's9', name: 'Steady', availability: 'available' }] };
const w1 = refreshTeamAvailability('delta'); await settle(); const d1 = await w1;
assert.equal(sent[sent.length - 1], '', 'the first poll has no validator');
now += 60_000;
const w2 = refreshTeamAvailability('delta'); await settle(); const d2 = await w2;
assert.notEqual(sent[sent.length - 1], '', 'the next poll sends the validator');
assert.equal(d2, d1, 'a 304 hands back the data the poll already had');
now += 60_000;
const w3 = refreshTeamAvailability('delta', true); await settle(); await w3;
assert.equal(sent[sent.length - 1], '', 'a forced refresh asks for the whole status');
now += 60_000;
payload = { agents: [{ session_id: 's9', name: 'Steady', availability: 'busy' }] };
const w4 = refreshTeamAvailability('delta'); await settle(); const d4 = await w4;
assert.equal(d4.agents[0].availability, 'busy', 'a changed status comes back whole');

// 9. The team page's own timers (task #28948): the Agents tab's 15 s poll and the header's 3 s / 30 s read ask for the status, but are not a user action, so they
// join a request already in flight (the sidebar's, or each other's) and send the validator: one /status for all three, and a 304 when nothing changed.
now += 60_000;
payload = { agents: [{ session_id: 's7', name: 'Page', availability: 'available' }] };
const calls9 = calls;
const side = refreshTeamAvailability('epsilon'); // the sidebar's badge poll, in flight
const tabPoll = pollTeamAvailability('epsilon'), headerPoll = pollTeamAvailability('epsilon');
assert.equal(calls, calls9 + 1, 'the page timers join the sidebar request in flight: no second /status');
await settle(); const [tabData, headerData] = await Promise.all([tabPoll, headerPoll]); await side;
assert.equal(tabData, headerData, 'both timers get the one answer');
now += 60_000;
const calls9b = calls;
const again = pollTeamAvailability('epsilon'); // inside the 5 s gate this is not skipped: a timer's tick is the read it wanted, but it is validated
assert.equal(calls, calls9b + 1);
await settle(); const againData = await again;
assert.notEqual(sent[sent.length - 1], '', 'a page timer poll sends the validator');
assert.equal(againData, tabData, 'unchanged: a 304 hands back the data already held');
for (const file of ['team_agents_page.js', 'team_page.js']) {
    const src = fs.readFileSync(new URL(`../../coral-go/pkg/frontend/static/${file}`, import.meta.url), 'utf8');
    assert.ok(/pollTeamAvailability\(/.test(src), `${file} reads the status for its timer through pollTeamAvailability`);
}

Date.now = realNow;
console.log('PASS team availability polling: in-flight dedupe, completion throttle + backoff, hidden tabs, change detection, errors, 304');
process.exit(0);
