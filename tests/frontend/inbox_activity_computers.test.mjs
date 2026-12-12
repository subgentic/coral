// The Activity folder across computers (#15380, A): every online computer's record is read on its own, rows keep their computer and never collide on id, a computer that fails or refuses does not fail the folder, each computer
// has its own cursor, and forget() clears it all. jsdom, no browser: node inbox_activity_computers.test.mjs
import assert from 'node:assert';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { JSDOM } from 'jsdom';

const here = path.dirname(fileURLToPath(import.meta.url));
const dir = path.resolve(here, '../../coral-go/pkg/frontend/static');
const dom = new JSDOM('<!doctype html><body><script id="coral-boot" type="application/json">{"mode":"local"}</script></body>', { url: 'http://127.0.0.1:8420/' });
for (const k of ['window', 'document', 'navigator', 'localStorage', 'location', 'sessionStorage', 'getComputedStyle', 'HTMLElement', 'Element', 'Node', 'Event', 'CustomEvent', 'MutationObserver', 'AbortController']) {
    Object.defineProperty(globalThis, k, { value: dom.window[k] ?? globalThis[k], configurable: true, writable: true });
}
globalThis.matchMedia = () => ({ matches: false }); // jsdom has none: the table's head asks whether the screen is a touch one (#17869); this is a mouse's
const asked = [];
let plan = {};
const json = (b, status = 200) => new Response(JSON.stringify(b), { status, headers: { 'content-type': 'application/json' } });
globalThis.fetch = async (url) => {
    const u = new URL(String(url), 'http://127.0.0.1:8420');
    const m = /^\/api\/remote\/([^/]+)(\/api\/activity)$/.exec(u.pathname);
    const server = m ? m[1] : u.pathname === '/api/activity' ? 'local' : null;
    assert.ok(server, `an unexpected request: ${u.pathname}`);
    const p = plan[server] || {};
    asked.push({ server, before: u.searchParams.get('before'), before_at: u.searchParams.get('before_at') });
    if (p.status === 403) return json(p.code ? { error: 'refused', code: p.code } : { error: 'owner_only' }, 403);
    if (p.status && p.status !== 200) return json({ error: 'boom' }, p.status);
    const before = u.searchParams.get('before');
    const all = p.ids || [];
    const beforeAt = u.searchParams.get('before_at');
    const ordered = p.exact ? [...all].sort((a, b) => b.at.localeCompare(a.at) || b.id - a.id) : all;
    const got = ordered.filter(a => before == null || (p.exact && beforeAt ? a.at < beforeAt || (a.at === beforeAt && a.id < Number(before)) : a.id < Number(before))).slice(0, Number(u.searchParams.get('limit')));
    const last = got[got.length - 1];
    return json({ actions: got.map(a => ({ id: a.id, team: 'team', at: a.at, action: 'approved', item_kind: 'file', item_id: a.item_id || 'x', source: 'local' })), check: p.check || { intact: true, rows: all.length, note: '' }, ...(p.exact && last ? { next_before: last.id, next_before_at: last.at } : {}) });
};
const { state } = await import(pathToFileURL(path.join(dir, 'state.js')).href);
const AC = await import(pathToFileURL(path.join(dir, 'inbox_activity.js')).href);
const online = ids => ids.map(id => ({ id, label: id.toUpperCase(), status: 'online' }));
const reset = (servers, p) => { asked.length = 0; plan = p; state.hub = !!servers; state.servers = servers; AC.forget(); };
const at = n => new Date(Date.UTC(2026, 10, 10, 12, n)).toISOString();
const filt = () => AC.filtered({ q: '', team: '', agent: '', goal: '', decision: '', action: '', from: '', order: 'newest' });

// this computer alone: read as it always was (one request, no server on the rows)
reset(undefined, { local: { ids: [{ id: 1, at: at(1) }] } });
await AC.refresh();
assert.deepEqual(asked.map(a => a.server), ['local']);
assert.equal(AC.total(), 1);

// two computers with the same ids: both are read, rows keep their computer, keys never collide, newest first across them
reset(online(['srv1', 'srv2']), { local: { ids: [{ id: 1, at: at(5) }] }, srv1: { ids: [{ id: 1, at: at(4) }, { id: 2, at: at(1) }] }, srv2: { ids: [{ id: 1, at: at(3) }] } });
await AC.refresh();
assert.deepEqual(asked.map(a => a.server).sort(), ['local', 'srv1', 'srv2']);
assert.equal(AC.total(), 4, 'ids repeat on each computer: nothing is dropped as a duplicate');
const rows = filt();
assert.deepEqual(rows.map(AC.keyOf).sort(), ['1', 'srv1/1', 'srv1/2', 'srv2/1'].sort());
assert.deepEqual(rows.map(r => r.at), [at(5), at(4), at(3), at(1)], 'merged by time, newest first');
assert.deepEqual(rows.map(r => r.team).sort(), ['@srv1/team', '@srv1/team', '@srv2/team', 'team'], 'a remote team is qualified by the Hub\'s own id for the computer');

// one computer fails, one is a grantee (403): the folder still shows the rest, and says which could not be read
reset(online(['srv1', 'srv2', 'srv3']), { local: { ids: [{ id: 1, at: at(5) }] }, srv1: { status: 500 }, srv2: { status: 403 }, srv3: { ids: [{ id: 7, at: at(2) }] } });
await AC.refresh();
assert.equal(AC.total(), 2);
// #15730: the computers that are not in the folder are NAMED with why, never left out silently: the failed one, the refused one (an older Coral, or a guest) and one that is offline (never asked)
assert.deepEqual(AC.missingComputers().map(m => m.id).sort(), ['srv1', 'srv2']);
assert.match(AC.missingWords(AC.missingComputers()), /SRV1 \(could not be read\)/);
assert.match(AC.missingWords(AC.missingComputers()), /SRV2 \(refused to give its record: an older Coral may need an update\)/);
// task #25987: a refusal with a code says the TRUE reason: a hub with no owner stamp there yet (operator_only) is told to be approved; it is not blamed on an older Coral
reset(online(['srv1', 'srv2']), { local: { ids: [{ id: 1, at: at(5) }] }, srv1: { status: 403, code: 'operator_only' }, srv2: { status: 403, code: 'owner_only' } });
await AC.refresh();
{
    const words = AC.missingWords(AC.missingComputers());
    assert.match(words, /SRV1 \(refused to give its record: its record is hidden until this hub is approved there: in Settings > Computers, open it and press Approve through this hub\)/);
    assert.match(words, /SRV2 \(refused to give its record: its record is for the account it is linked to only\)/);
    assert.doesNotMatch(words, /older Coral/, 'an owner-stamp refusal is never blamed on an older Coral');
}
reset([...online(['srv1', 'srv2']), { id: 'srv3', label: 'SRV3', status: 'offline' }], { local: { ids: [{ id: 1, at: at(5) }] }, srv1: { ids: [{ id: 3, at: at(4) }] }, srv2: { ids: [{ id: 4, at: at(3) }] } });
await AC.refresh();
assert.deepEqual(asked.map(a => a.server).sort(), ['local', 'srv1', 'srv2'], 'an offline computer is not asked');
assert.equal(AC.total(), 3);
assert.deepEqual(AC.missingComputers(), [{ id: 'srv3', why: 'offline' }], 'an offline computer is named as missing');
assert.equal(AC.missingWords(AC.missingComputers(), AC.shownComputers()), 'Not in this list: SRV3 (offline). Showing actions from This computer, SRV1, SRV2.'); // #19924: the approved mock's words ("Not in this list: Mac Mini (offline). Showing actions from Mac Studio.")
// each row's From names its computer, and the Computer filter keeps one computer's rows
assert.deepEqual(filt().map(r => AC.fromCell(r)).sort(), ['SRV1', 'SRV2', 'This computer']);
const AFm = await import(pathToFileURL(path.join(dir, 'operator_activity_filters.js')).href);
assert.deepEqual(AC.filtered({ q: '', team: '', server: 'srv1', agent: '', goal: '', decision: '', action: '', from: '', order: 'newest' }).map(AC.keyOf), ['srv1/3'], 'the Computer filter keeps one computer');
assert.deepEqual(AC.filtered({ q: '', team: '', server: 'local', agent: '', goal: '', decision: '', action: '', from: '', order: 'newest' }).map(AC.keyOf), ['1'], 'and this computer is its own');
assert.equal(AFm.chips({ ...AFm.EMPTY, server: 'srv1' }).length, 1, 'a chip says which computer');

// every computer refuses 403: denied, as one computer always was; every one failing: failed
reset(online(['srv1']), { local: { status: 403 }, srv1: { status: 403 } });
await AC.refresh();
assert.equal(AC.total(), 0);

// #21409: a known offline computer does not replace the loading state before the read answers.
reset([{ id: 'srv1', label: 'SRV1', status: 'offline' }], { local: { ids: [] } });
assert.equal(AC.spec({}, {}).empty?.line, 'Reading the record…', 'before the first read');
assert.equal(AC.spec({}, {}).node().querySelector('.activity-check-partial'), null);
const realFetch = globalThis.fetch;
let answerRead;
const pendingRead = new Promise(resolve => { answerRead = resolve; });
globalThis.fetch = async (...args) => { await pendingRead; return realFetch(...args); };
try {
    const reading = AC.refresh();
    assert.equal(AC.spec({}, {}).empty?.line, 'Reading the record…', 'while the read is in flight');
    assert.equal(AC.spec({}, {}).node().querySelector('.activity-check-partial'), null);
    answerRead();
    await reading;
    assert.equal(AC.spec({}, {}).empty, null, 'the answered partial read keeps its notice');
    assert.match(AC.spec({}, {}).node().textContent, /SRV1 \(offline\)/);
} finally { answerRead(); globalThis.fetch = realFetch; }

// #21399: partial failure is not an empty record. The renderer must keep the notice node,
// including when the answering computer returned no actions. A retry removes the notice.
reset(online(['srv1']), { local: { ids: [] }, srv1: { status: 502 } });
await AC.refresh();
let partial = AC.spec({}, {});
assert.equal(partial.empty, null, 'keep the notice instead of rendering Nothing yet');
assert.match(partial.node().textContent, /Activity from 1 computer \(SRV1\) could not be read\./);
assert.equal(partial.rows.length, 0);
plan.local.ids = [{ id: 11, at: at(1) }];
await AC.refresh();
partial = AC.spec({}, {});
assert.equal(partial.rows.length, 1, 'the answering computer keeps its row');
assert.match(partial.node().textContent, /Activity from 1 computer \(SRV1\) could not be read\./);
plan.local = { status: 502 };
await AC.refresh();
assert.equal(AC.spec({}, {}).empty.line, 'The record could not be read.', 'all failures keep the existing error');
reset(online(['srv1', 'srv2']), { local: { ids: [] }, srv1: { status: 502 }, srv2: { status: 502 } });
await AC.refresh();
assert.match(AC.spec({}, {}).node().textContent, /Activity from 2 computers could not be read\./);
plan = {};
await AC.refresh();
assert.equal(AC.spec({}, {}).empty.line, 'Nothing yet.', 'only a fully answered empty read says Nothing yet');
assert.equal(AC.spec({}, {}).node().querySelector('.activity-check-partial'), null);

// #21417: a redraw during a refresh must keep the known gap, even when the
// completed read has the same signature and therefore does not redraw again.
reset(online(['srv1']), { local: { ids: [{ id: 11, at: at(1) }] }, srv1: { status: 502 } });
await AC.refresh();
assert.ok(AC.spec({}, {}).node().querySelector('.activity-check-partial'));
let finishRefresh;
const refreshGate = new Promise(resolve => { finishRefresh = resolve; });
globalThis.fetch = async (...args) => { await refreshGate; return realFetch(...args); };
try {
    const refreshing = AC.refresh();
    const during = AC.spec({}, {});
    let rendered = during.node(); // another UI change redraws while the network read is pending
    const signature = during.signature;
    assert.equal(during.rows.length, 1, 'existing rows remain during refresh');
    finishRefresh();
    await refreshing;
    const after = AC.spec({}, {});
    assert.equal(after.signature, signature, 'the same result does not trigger a new render');
    if (after.signature !== signature) rendered = after.node();
    assert.ok(rendered.querySelector('.activity-check-partial'), 'the partial notice survives a refresh with an unchanged signature');
    assert.match(rendered.textContent, /Activity from 1 computer \(SRV1\) could not be read\./);
} finally { finishRefresh(); globalThis.fetch = realFetch; }

// older actions: each computer has its own cursor (its own smallest id), never another's
const many = (from, n, t0) => Array.from({ length: n }, (_, i) => ({ id: from - i, at: at(t0 + i) }));
reset(online(['srv1']), { local: { ids: many(1000, 200, 0) }, srv1: { ids: [{ id: 5000, at: at(1) }] } });
await AC.refresh();
assert.equal(AC.total(), 201);
asked.length = 0;
await AC.refresh(null, { next: true });
assert.deepEqual(asked.map(a => `${a.server}:${a.before}`), ['local:801'], 'only the computer with more is asked, with its own cursor');

// #21432: the exact cursor is the reply's pair, not the smallest id among merged rows.
// IDs increase while timestamps decrease, so deriving before from a minimum cannot pass.
const timed = (start, minute) => Array.from({ length: 450 }, (_, i) => ({ id: start + i, at: at(minute - i) }));
reset(online(['srv1']), { local: { exact: true, ids: timed(1000, 1000) }, srv1: { exact: true, ids: timed(5000, 2000) } });
await AC.refresh();
assert.ok(asked.every(a => a.before === null && a.before_at === null), 'first pages have no cursor');
for (const [idOffset, minuteOffset] of [[199, 199], [399, 399]]) {
    asked.length = 0;
    await AC.refresh(null, { next: true });
    assert.deepEqual(asked, [
        { server: 'local', before: String(1000 + idOffset), before_at: at(1000 - minuteOffset) },
        { server: 'srv1', before: String(5000 + idOffset), before_at: at(2000 - minuteOffset) },
    ], 'each computer gets its own exact pair on both older-page reads');
}
assert.equal(AC.total(), 900, 'all actions across three pages on each computer remain visible');

// The single-computer path uses the same reply pair and advances it on every page.
reset(undefined, { local: { exact: true, ids: timed(1000, 1000) } });
await AC.refresh();
for (const offset of [199, 399]) {
    asked.length = 0;
    await AC.refresh(null, { next: true });
    assert.deepEqual(asked, [{ server: 'local', before: String(1000 + offset), before_at: at(1000 - offset) }]);
}
assert.equal(AC.total(), 450);

// An older computer omits next_before_at: preserve ID-only paging alongside a modern one.
reset(online(['srv1']), { local: { ids: many(1000, 450, 0) }, srv1: { exact: true, ids: timed(5000, 2000) } });
await AC.refresh();
for (const offset of [199, 399]) {
    asked.length = 0;
    await AC.refresh(null, { next: true });
    assert.deepEqual(asked, [
        { server: 'local', before: String(1000 - offset), before_at: null },
        { server: 'srv1', before: String(5000 + offset), before_at: at(2000 - offset) },
    ]);
}
assert.equal(AC.total(), 900);
reset(undefined, { local: { ids: many(1000, 450, 0) } });
await AC.refresh();
for (const offset of [199, 399]) {
    asked.length = 0;
    await AC.refresh(null, { next: true });
    assert.deepEqual(asked, [{ server: 'local', before: String(1000 - offset), before_at: null }]);
}
assert.equal(AC.total(), 450);

// a computer that leaves the list takes its actions along, even for a page of older ones (#15404)
reset(online(['srv1', 'srv2']), { local: { ids: [{ id: 1, at: at(1) }] }, srv1: { ids: [{ id: 1, at: at(2) }] }, srv2: { ids: [{ id: 1, at: at(3) }] } });
await AC.refresh();
assert.equal(AC.total(), 3);
state.servers = online(['srv1']);
await AC.refresh(null, { next: true });
assert.deepEqual(filt().map(AC.keyOf).sort(), ['1', 'srv1/1'], 'srv2 is gone from the list: its rows are not shown');

// a remote file's row opens on ITS computer: the open callback gets the row with its qualified team, which is what the sidebar reads the computer from (Security INFO #15405, #15427)
const { splitKey } = await import(pathToFileURL(path.join(dir, 'server_base.js')).href);
const digest = 'ab'.repeat(32);
reset(online(['srv1']), { local: { ids: [] }, srv1: { ids: [{ id: 9, at: at(4), item_id: digest }] } });
await AC.refresh();
const opened = [];
const table = AC.spec(filt(), { file: r => opened.push(r), goal() {}, question() {}, task() {}, agent() {}, message() {}, chat() {}, workflow() {}, job() {} }).node();
document.body.append(table);
const btn = table.querySelector('button.ir-name');
assert.ok(btn, 'the row has a button that opens its file');
btn.click();
await Promise.resolve(); // The file opener resolves the row before handing it to the viewer (#24017).
assert.equal(opened.length, 1, 'clicking the remote file row opens it once');
assert.equal(opened[0].server, 'srv1');
assert.equal(splitKey(opened[0].team).server, 'srv1', 'the sidebar takes the computer from the team, so it is the row\'s own computer, never this one');
assert.equal(opened[0].item_id, digest);

// a sign-out clears it all (the page's own event, not only a call)
document.dispatchEvent(new window.CustomEvent('coral:signed-out'));
assert.equal(AC.total(), 0, 'coral:signed-out forgets');

// forget clears everything
AC.forget();
assert.equal(AC.total(), 0);
console.log('ok inbox_activity_computers');
