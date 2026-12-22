// Task #28589 (coral-hub #28586): window.coralHubLive.select and #hub-live-slot in the agent header, through Coral Hub only.
//  (a) no handler: the slot is never made, nothing runs; (b) every selection change calls select(null) at once, before any read; (c) a read that answers after a newer selection never selects the old one;
//  (d) same-named agents on different teams or computers pass distinct { server, team, key }; (e) a live or paused agent keeps Live/Stop/Review and does not select a target; (f) at this computer (not through
//  the Hub) nothing of it runs (hub_live_hook_local.test.mjs). Run on its own: node hub_live_hook.test.mjs
import assert from 'node:assert/strict';
import test from 'node:test';
import { installDom, importUi } from './helpers/jsdom_env.mjs';

installDom({ mode: 'cloud' });
let links = {}, hold = {}, failWith = 0; const stops = []; // computer id -> stop-targets rows; computer id -> a promise that holds its answer
const goodFetch = async url => {
    const u = String(url);
    const st = u.match(/^\/api\/remote\/([^/]+)\/api\/live\/links\/([^/]+)\/stop/); if (st) { stops.push({ server: st[1], id: st[2] }); return Response.json({ ok: true }); }
    const m = u.match(/^\/api\/remote\/([^/]+)\/api\/live\/links\/stop-targets/);
    if (!m) return Response.json({}, { status: 404 });
    if (hold[m[1]]) await hold[m[1]];
    if (failWith) return Response.json({}, { status: failWith });
    return Response.json({ links: links[m[1]] || [] });
};
globalThis.fetch = window.fetch = goodFetch;
const { syncLiveEntry } = await importUi('agent_live_entry');
const agent = (server, team, key) => ({ server, board_project: team, board_subscriber_id: key, agent_type: 'claude', type: 'live' });
const calls = [];
const install = () => { calls.length = 0; globalThis.coralHubLive = { select: t => calls.push(t === null ? null : { ...t }) }; };
const tick = () => new Promise(r => setImmediate(r));
const own = () => document.getElementById('agent-live-slot');

test('(a) no handler: no hub slot is made and nothing is called', async () => {
    delete globalThis.coralHubLive; links = {};
    await syncLiveEntry(agent('m1', 'dev', 'Ana'));
    assert.equal(document.getElementById('hub-live-slot'), null);
});

test('an eligible agent selects its target after the read; the slot sits beside the Live slot, empty and hidden', async () => {
    install(); links = {};
    await syncLiveEntry(agent('m1', 'dev', 'Ana'));
    assert.deepEqual(calls, [null, { server: 'm1', team: 'dev', key: 'Ana' }]);
    const hub = document.getElementById('hub-live-slot');
    assert.ok(hub && hub.hidden && !hub.hasChildNodes() && own().nextElementSibling === hub);
});

test('(b) a new selection calls select(null) at once, before its read answers, and empties the slot', async () => {
    install(); links = {};
    const hub = document.getElementById('hub-live-slot'); hub.hidden = false; hub.append('hub content');
    let release; hold.m2 = new Promise(r => { release = r; });
    const pending = syncLiveEntry(agent('m2', 'dev', 'Bo'));
    assert.deepEqual(calls, [null]);
    assert.ok(hub.hidden && !hub.hasChildNodes());
    release(); await pending; hold = {};
    assert.deepEqual(calls, [null, { server: 'm2', team: 'dev', key: 'Bo' }]);
});

test('(c) a superseded read never selects the old agent', async () => {
    install(); links = {};
    let release; hold.m1 = new Promise(r => { release = r; });
    const first = syncLiveEntry(agent('m1', 'dev', 'Ana'));
    const second = syncLiveEntry(agent('m2', 'ops', 'Cy'));
    await second; release(); await first; await tick(); hold = {};
    assert.deepEqual(calls, [null, null, { server: 'm2', team: 'ops', key: 'Cy' }]);
});

test('(d) agents of one name on different teams and computers pass distinct targets', async () => {
    install(); links = {};
    await syncLiveEntry(agent('m1', 'dev', 'Lead'));
    await syncLiveEntry(agent('m1', 'ops', 'Lead'));
    await syncLiveEntry(agent('m2', 'dev', 'Lead'));
    assert.deepEqual(calls.filter(Boolean), [{ server: 'm1', team: 'dev', key: 'Lead' }, { server: 'm1', team: 'ops', key: 'Lead' }, { server: 'm2', team: 'dev', key: 'Lead' }]);
});

test('(e) a live or a paused agent keeps its Live mark and Stop or Review, and selects no target', async () => {
    for (const [state, words] of [['live', 'Stop sharing'], ['paused', 'Live paused']]) {
        install(); links = { m1: [{ id: 'lv1', team: 'dev', agent_key: 'Ana', state }] };
        await syncLiveEntry(agent('m1', 'dev', 'Ana'));
        assert.deepEqual(calls, [null], state);
        assert.ok(own().textContent.includes(state === 'live' ? words : '') || own().querySelector('[aria-label="' + words + '"]'), state);
    }
});

test('a failed or missing link read leaves eligibility unknown: select(null) only, the slot stays empty', async () => {
    for (const status of [500, 404]) { // refused (null) and the Hub's missing route (MISSING)
        install(); failWith = status;
        await syncLiveEntry(agent('m1', 'dev', 'Ana'));
        assert.deepEqual(calls, [null], String(status));
        const hub = document.getElementById('hub-live-slot'); assert.ok(!hub || (hub.hidden && !hub.hasChildNodes()));
    }
    failWith = 0;
    install(); globalThis.fetch = window.fetch = async () => { throw new Error('offline'); };
    await syncLiveEntry(agent('m1', 'dev', 'Ana'));
    assert.deepEqual(calls, [null], 'a rejected request');
    globalThis.fetch = window.fetch = goodFetch;
});

test('a session that is not an agent on a board clears the Hub entry and selects nothing', async () => {
    install(); links = {};
    await syncLiveEntry({ server: 'm1', type: 'live', agent_type: 'terminal' });
    assert.deepEqual(calls, [null]);
});

test('a handler that throws does not break the header', async () => {
    globalThis.coralHubLive = { select() { throw new Error('boom'); } }; links = {};
    const err = console.error; console.error = () => {};
    try { await syncLiveEntry(agent('m1', 'dev', 'Ana')); } finally { console.error = err; }
});
test.after(() => window.close());

test('#28621: Laptop live, then Desktop (same team and key) with its lookup in flight: the slot is clear at once and a stale Stop sends nothing to Laptop', async () => {
    install(); stops.length = 0; links = { laptop: [{ id: 'lv-laptop', team: 'dev', agent_key: 'Ana', state: 'live' }], desktop: [] };
    await syncLiveEntry(agent('laptop', 'dev', 'Ana'));
    const staleStop = own().querySelector('.agent-live-stop');
    assert.ok(staleStop && !own().hidden, 'Laptop shows Live and Stop');
    let release; hold.desktop = new Promise(r => { release = r; });
    const pending = syncLiveEntry(agent('desktop', 'dev', 'Ana')); // the same team and key, another computer, its lookup held
    assert.ok(own().hidden && !own().hasChildNodes(), 'cleared synchronously, before Desktop answered');
    staleStop.click(); await tick();
    assert.deepEqual(stops, [], 'a stale Stop sends nothing');
    assert.equal(staleStop.disabled, false, 'and does not even start');
    release(); await pending; hold = {}; await tick();
    assert.deepEqual(stops, []);
    assert.ok(own().hidden && !own().hasChildNodes(), 'Desktop has no live link: nothing drawn');
});

test('#28621: a Stop pressed on the selected computer still stops that computer', async () => {
    install(); stops.length = 0; links = { laptop: [{ id: 'lv-laptop', team: 'dev', agent_key: 'Ana', state: 'live' }] };
    await syncLiveEntry(agent('laptop', 'dev', 'Ana'));
    own().querySelector('.agent-live-stop').click(); await tick(); await tick();
    assert.deepEqual(stops, [{ server: 'laptop', id: 'lv-laptop' }]);
});

test('#28653: a Stop button kept after Laptop -> Desktop -> Laptop (no link now) sends nothing; a Stop on a still-live same-target refresh still works', async () => {
    install(); stops.length = 0; links = { laptop: [{ id: 'lv-laptop', team: 'dev', agent_key: 'Ana', state: 'live' }], desktop: [] };
    await syncLiveEntry(agent('laptop', 'dev', 'Ana'));
    const kept = own().querySelector('.agent-live-stop');
    await syncLiveEntry(agent('desktop', 'dev', 'Ana'));
    links = { laptop: [], desktop: [] }; // Laptop has no live link any more
    await syncLiveEntry(agent('laptop', 'dev', 'Ana'));
    assert.ok(!kept.isConnected && own().hidden, 'the kept button is out of the slot and nothing is drawn');
    kept.click(); await tick(); await tick();
    assert.deepEqual(stops, [], 'a kept, disconnected Stop sends nothing');
    links = { laptop: [{ id: 'lv-laptop', team: 'dev', agent_key: 'Ana', state: 'live' }] }; // the same target refreshes with a live link: its controls work
    await syncLiveEntry(agent('laptop', 'dev', 'Ana'));
    await syncLiveEntry(agent('laptop', 'dev', 'Ana'));
    own().querySelector('.agent-live-stop').click(); await tick(); await tick();
    assert.deepEqual(stops, [{ server: 'laptop', id: 'lv-laptop' }]);
});

test('#28621: re-reading the same agent keeps its buttons up (no flicker); another agent clears them', async () => {
    install(); links = { laptop: [{ id: 'lv-laptop', team: 'dev', agent_key: 'Ana', state: 'live' }] };
    await syncLiveEntry(agent('laptop', 'dev', 'Ana'));
    let release; hold.laptop = new Promise(r => { release = r; });
    const again = syncLiveEntry(agent('laptop', 'dev', 'Ana'));
    assert.ok(own().querySelector('.agent-live-stop'), 'same target: still there while it re-reads');
    release(); await again; hold = {};
    hold.laptop = new Promise(r => { release = r; });
    const other = syncLiveEntry(agent('laptop', 'dev', 'Bo'));
    assert.ok(!own().hasChildNodes(), 'another agent: cleared at once');
    release(); await other; hold = {};
});
