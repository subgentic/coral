// #29838 (Hub #385708): Cloud native Saved queries Open and Done separately
// (?state=open&limit=200 and ?state=done&limit=200) per owned source so >=200
// Open messages never crowd out Done messages (and >=200 Done never crowd out
// Open), while keeping counts, capped notice, convTitles, deduplicated down
// reporting, source isolation, and loadSeq/onAccountForgotten guards accurate.
// Run: node saved_cloud_states_29838_unit.test.mjs
import assert from 'node:assert/strict';
import { installDom, importUi } from './helpers/jsdom_env.mjs';

installDom({
    mode: 'cloud',
    boot: { sharedComputers: true, inbox: 'native', saved: 'native' },
    html: '<div id="saved-ui"><div id="saved-bar"></div><div id="saved-status"></div><div id="saved-table"></div></div><button id="agentic-tab-saved"><span class="tab-count"></span></button>',
});

let fetchHandler = async () => Response.json({}, { status: 404 });
globalThis.fetch = async (url, opts) => fetchHandler(new URL(String(url), 'https://hub.example/'), opts || {});

// Account flags & saved routes resolve on import of saved.js.
fetchHandler = async (u) => {
    if (u.pathname === '/api/account') {
        return Response.json({ saved_native: true, saved_routes: { save: true, done: true, remove: true } });
    }
    return Response.json({}, { status: 404 });
};

const serverBase = await importUi('server_base');
await serverBase.initCloudAccountFlags();
assert.equal(serverBase.isCloud(), true);
assert.equal(serverBase.nativeSaved(), true);

const { state } = await importUi('state');
const { forgetAccountMemory } = await importUi('local_store');
const saved = await importUi('saved');

const mkItem = (id, { done = false, ref = 'board-a', title = 'Board A', snippet = `msg-${id}`, savedAt } = {}) => ({
    id,
    kind: 'board',
    key: String(id),
    ref,
    team: ref,
    title,
    snippet,
    saved_at: savedAt || new Date(Date.UTC(2026, 11, 27, 0, 0, id)).toISOString(),
    done_at: done ? '2026-12-27T12:00:00Z' : null,
});

const respondSaved = (allItems, u, { openOverride, doneOverride, totalOverride, hasMore, truncated } = {}) => {
    const st = u.searchParams.get('state');
    const lim = Number(u.searchParams.get('limit') || 200);
    const openAll = allItems.filter(i => !i.done_at);
    const doneAll = allItems.filter(i => !!i.done_at);
    const filtered = st === 'open' ? openAll : st === 'done' ? doneAll : allItems;
    const slice = filtered.slice(0, lim);
    const body = {
        items: slice,
        open: openOverride ?? openAll.length,
        done: doneOverride ?? doneAll.length,
        total: totalOverride ? totalOverride(st, filtered.length) : filtered.length,
    };
    if (hasMore) body.has_more = true;
    if (truncated) body.truncated = true;
    return Response.json(body);
};

// 1. Primary regression (#385708): 200 Open + 1 Done on owned m1; shared m2 must never be queried.
{
    state.hub = true;
    state.servers = [
        { id: 'm1', label: 'Owner Mac', owner: true, status: 'online', coral_version: '2.2.13', effective_mode: 'interact' },
        { id: 'm2', label: 'Shared Mac', owner: false, shared: true, status: 'online', coral_version: '2.2.13', effective_mode: 'interact' },
    ];
    assert.equal(serverBase.sharedComputersOn(), true);
    assert.equal(serverBase.personalInboxAllowed('m2'), true);
    const items = [
        ...Array.from({ length: 200 }, (_, i) => mkItem(i + 1, { ref: 'open-board', title: 'Open Board', snippet: `open-${i + 1}` })),
        mkItem(201, { done: true, ref: 'done-board', title: 'Done Board', snippet: 'done-must-be-visible' }),
    ];
    const calls = [];
    fetchHandler = async (u) => {
        if (u.pathname === '/api/remote/m1/api/saved') {
            calls.push(u.pathname + u.search);
            return respondSaved(items, u);
        }
        if (u.pathname.startsWith('/api/remote/m2/')) calls.push(u.pathname + u.search);
        return Response.json({}, { status: 404 });
    };

    saved.setSavedTab('open');
    await saved.loadSaved();
    assert.deepEqual(calls.slice().sort(), [
        '/api/remote/m1/api/saved?state=done&limit=200',
        '/api/remote/m1/api/saved?state=open&limit=200',
    ], 'Cloud loadCloud sends separate state=open and state=done queries only to owned sources');

    const openView = saved.savedView();
    assert.equal(openView.shown.length, 200, 'Open tab shows all 200 open items');
    assert.deepEqual(openView.totals, { open: 200, done: 1 }, 'totals reflect both open and done counts');
    assert.equal(openView.capped, true, '200 open items marks capped');
    assert.deepEqual(openView.down, []);

    saved.setSavedTab('done');
    const doneView = saved.savedView();
    assert.equal(doneView.shown.length, 1, 'Done tab shows the 1 Done item even with 200 Open items');
    assert.equal(doneView.shown[0].id, 201);
    assert.equal(doneView.shown[0].snippet, 'done-must-be-visible');
    assert.equal(doneView.shown[0].server, 'm1');
    assert.deepEqual(doneView.totals, { open: 200, done: 1 });

    // convTitles includes conversations from both Open and Done items.
    const convs = saved.savedPageOptions().conv.values;
    assert.ok(convs.includes('open-board') && convs.includes('done-board'), 'convTitles covers both Open and Done: ' + JSON.stringify(convs));
}

// 2. Reverse direction + >200 true server counts: 1 Open + 250 Done (200 returned for Done).
{
    const items = [
        mkItem(1, { ref: 'only-open', title: 'Only Open', snippet: 'open-must-be-visible' }),
        ...Array.from({ length: 250 }, (_, i) => mkItem(i + 2, { done: true, ref: 'many-done', title: 'Many Done', snippet: `done-${i + 1}` })),
    ];
    fetchHandler = async (u) => u.pathname === '/api/remote/m1/api/saved' ? respondSaved(items, u) : Response.json({}, { status: 404 });

    saved.setSavedTab('open');
    await saved.loadSaved();
    const openView = saved.savedView();
    assert.equal(openView.shown.length, 1, '1 Open item is visible despite 250 Done items');
    assert.equal(openView.shown[0].snippet, 'open-must-be-visible');
    assert.deepEqual(openView.totals, { open: 1, done: 250 }, 'true server done count (250) is preserved');
    assert.equal(openView.capped, false, 'Open tab is not capped when only Done hit 200 (#29848)');
    assert.deepEqual(openView.cappedSources, []);

    saved.setSavedTab('done');
    const doneView = saved.savedView();
    assert.equal(doneView.shown.length, 200, 'Done tab shows up to 200 done items');
    assert.deepEqual(doneView.totals, { open: 1, done: 250 });
    assert.equal(doneView.capped, true, 'Done tab is capped when Done hit 200 (#29848)');
    assert.deepEqual(doneView.cappedSources, [{ id: 'm1', label: 'Owner Mac', state: 'done' }]);
}

// 3. Uncapped (<200 and total === items.length) vs capped via total > items.length (<200 returned).
{
    const small = [mkItem(1), mkItem(2), mkItem(3, { done: true })];
    fetchHandler = async (u) => u.pathname === '/api/remote/m1/api/saved' ? respondSaved(small, u) : Response.json({}, { status: 404 });
    saved.setSavedTab('open');
    await saved.loadSaved();
    assert.equal(saved.savedView().capped, false, 'small complete list is not capped');
    assert.deepEqual(saved.savedView().totals, { open: 2, done: 1 });

    fetchHandler = async (u) => u.pathname === '/api/remote/m1/api/saved'
        ? respondSaved(small, u, { openOverride: 15, totalOverride: (st, n) => st === 'open' ? 15 : n })
        : Response.json({}, { status: 404 });
    await saved.loadSaved();
    assert.equal(saved.savedView().capped, true, 'd.total > d.items.length marks capped even under 200 items');
    assert.deepEqual(saved.savedView().totals, { open: 15, done: 1 });
}

// 4. Deduplication & validation: hostile IDs rejected, mismatched state & mid-flight transition deduped.
{
    fetchHandler = async (u) => {
        if (u.pathname !== '/api/remote/m1/api/saved') return Response.json({}, { status: 404 });
        const st = u.searchParams.get('state');
        if (st === 'open') {
            return Response.json({
                items: [
                    mkItem(10, { snippet: 'transitioning' }),
                    mkItem(11, { done: true, snippet: 'wrong-state-ignored' }),
                    { ...mkItem(12), id: '../escape' },
                ],
                open: 1,
                done: 1,
                total: 1,
            });
        }
        return Response.json({
            items: [
                mkItem(10, { done: true, snippet: 'transitioning-now-done' }),
            ],
            open: 1,
            done: 1,
            total: 1,
        });
    };
    await saved.loadSaved();
    saved.setSavedTab('open');
    assert.equal(saved.savedView().shown.length, 0, 'transitioned item is deduplicated (not shown in both Open and Done)');
    saved.setSavedTab('done');
    assert.equal(saved.savedView().shown.length, 1);
    assert.equal(saved.savedView().shown[0].id, 10);
    assert.equal(saved.savedView().shown[0].snippet, 'transitioning-now-done');
}

// 5. Error deduplication: both queries failing (409 update / 403 ownerOnly) produce one down entry; partial failure keeps succeeding state.
{
    fetchHandler = async (u) => {
        if (u.pathname === '/api/remote/m1/api/saved') {
            return Response.json({ error: 'coral_too_old', min: '2.2.14' }, { status: 409 });
        }
        return Response.json({}, { status: 404 });
    };
    await saved.loadSaved();
    let v = saved.savedView();
    assert.equal(v.down.length, 1, 'both state queries failing produces exactly one down entry per source');
    assert.equal(v.down[0].id, 'm1');
    assert.match(v.down[0].update, /2\.2\.14/);
    assert.equal(v.notice.split('2.2.14').length - 1, 1, 'update notice appears once per source');

    fetchHandler = async (u) => {
        if (u.pathname === '/api/remote/m1/api/saved') {
            return Response.json({ error: 'owner_only' }, { status: 403 });
        }
        return Response.json({}, { status: 404 });
    };
    await saved.loadSaved();
    v = saved.savedView();
    assert.equal(v.down.length, 1, 'dual 403 produces one ownerOnly down entry');
    assert.equal(v.down[0].ownerOnly, true);

    // Partial failure: open succeeds, done returns 502.
    fetchHandler = async (u) => {
        if (u.pathname !== '/api/remote/m1/api/saved') return Response.json({}, { status: 404 });
        if (u.searchParams.get('state') === 'open') return Response.json({ items: [mkItem(50), mkItem(51)], open: 2, done: 3, total: 2 });
        return Response.json({ error: 'unreachable' }, { status: 502 });
    };
    saved.setSavedTab('open');
    await saved.loadSaved();
    v = saved.savedView();
    assert.equal(v.down.length, 0, 'Open tab has no down notice when only Done failed (#29848)');
    assert.equal(v.shown.length, 2, 'succeeding state items are kept on partial failure');
    assert.deepEqual(v.totals, { open: 2, done: 0 }, 'failed state contributes 0 rather than phantom count');
    saved.setSavedTab('done');
    v = saved.savedView();
    assert.equal(v.down.length, 1, 'Done tab reports the failed Done source');
    assert.equal(v.down[0].state, 'done');
}

// 7. Gap 1 (#29848): Alpha + Beta where only Beta Done fails (502) -> Open has no Beta notice, Done has Beta notice + scoped Retry; per-(source, state) cap naming.
{
    state.servers = [
        { id: 'alpha', label: 'Alpha', owner: true, status: 'online', coral_version: '2.2.13', effective_mode: 'interact' },
        { id: 'beta', label: 'Beta', owner: true, status: 'online', coral_version: '2.2.13', effective_mode: 'interact' },
    ];
    // First verify uncapped Open + failed Beta Done keeps openIncomplete === false.
    fetchHandler = async (u) => {
        if (u.pathname === '/api/remote/alpha/api/saved') return respondSaved([mkItem(1), mkItem(2, { done: true })], u);
        if (u.pathname === '/api/remote/beta/api/saved') {
            if (u.searchParams.get('state') === 'done') return Response.json({ error: 'unreachable' }, { status: 502 });
            return respondSaved([mkItem(10)], u);
        }
        return Response.json({}, { status: 404 });
    };
    saved.setSavedTab('open');
    await saved.loadSaved();
    assert.equal(saved.savedView().openIncomplete, false, 'Open count stays complete when only Beta Done failed and Open is uncapped');
    assert.deepEqual(saved.savedView().down, [], 'Open tab has no Beta failure notice');
    saved.setSavedTab('done');
    assert.equal(saved.savedView().openIncomplete, false, 'openIncomplete stays false on Done tab when Open succeeded');
    assert.equal(saved.savedView().down.length, 1, 'Done tab shows Beta Done failure');

    const alphaItems = [
        ...Array.from({ length: 200 }, (_, i) => mkItem(i + 1, { snippet: `alpha-open-${i + 1}` })),
        mkItem(301, { done: true, snippet: 'alpha-done-1' }),
    ];
    const betaItems = [
        mkItem(1, { snippet: 'beta-open-1' }),
        mkItem(2, { done: true, snippet: 'beta-done-recovered' }),
    ];
    let betaDoneFails = true;
    const retryCalls = [];
    fetchHandler = async (u) => {
        retryCalls.push(u.pathname + u.search);
        if (u.pathname === '/api/remote/alpha/api/saved') return respondSaved(alphaItems, u);
        if (u.pathname === '/api/remote/beta/api/saved') {
            if (u.searchParams.get('state') === 'done' && betaDoneFails) return Response.json({ error: 'unreachable' }, { status: 502 });
            return respondSaved(betaItems, u);
        }
        return Response.json({}, { status: 404 });
    };
    saved.setSavedTab('open');
    await saved.loadSaved();
    let v = saved.savedView();
    assert.equal(v.shown.length, 201, 'Open tab keeps Alpha (200) + Beta (1) Open rows');
    assert.deepEqual(v.totals, { open: 201, done: 1 });
    assert.deepEqual(v.down, [], 'Open tab shows no Beta missing-messages notice when only Beta Done failed');
    assert.equal(v.capped, true);
    assert.deepEqual(v.cappedSources, [{ id: 'alpha', label: 'Alpha', state: 'open' }], 'Open cap names only Alpha');

    saved.setSavedTab('done');
    v = saved.savedView();
    assert.deepEqual(v.shown.map(i => i.snippet), ['alpha-done-1']);
    assert.equal(v.capped, false, 'Done tab is not capped when only Alpha Open hit 200');
    assert.deepEqual(v.cappedSources, []);
    assert.equal(v.down.length, 1);
    assert.equal(v.down[0].id, 'beta');
    assert.equal(v.down[0].state, 'done');

    // Scoped Retry for Beta Done: fetches ONLY Beta Done, recovers Beta Done, preserves Alpha rows & counts, clears Beta down notice.
    retryCalls.length = 0;
    betaDoneFails = false;
    const retried = await saved.retrySavedSource('beta', 'done');
    assert.equal(retried, true);
    assert.deepEqual(retryCalls, ['/api/remote/beta/api/saved?state=done&limit=200'], 'scoped Retry only queries the failed (source, state)');
    v = saved.savedView();
    assert.deepEqual(v.down, [], 'Beta Done failure notice clears after retry');
    assert.deepEqual(v.totals, { open: 201, done: 2 }, 'Alpha + Beta counts are both preserved after retry');
    assert.deepEqual(v.shown.map(i => `${i.server}:${i.snippet}`).sort(), ['alpha:alpha-done-1', 'beta:beta-done-recovered']);
    saved.setSavedTab('open');
    assert.equal(saved.savedView().shown.length, 201, 'Open tab rows stayed intact after Done retry');
    assert.deepEqual(saved.savedView().cappedSources, [{ id: 'alpha', label: 'Alpha', state: 'open' }]);
}

// 8. Gap 2 (#29848): Cloud agent bookmarks with identical id & session_id across Alpha and Beta open their exact computer (live & ended); shared computer refused.
{
    state.servers = [
        { id: 'alpha', label: 'Alpha', owner: true, status: 'online', coral_version: '2.2.13', effective_mode: 'interact' },
        { id: 'beta', label: 'Beta', owner: true, status: 'online', coral_version: '2.2.13', effective_mode: 'interact' },
        { id: 'gamma', label: 'Gamma Shared', owner: false, shared: true, status: 'online', coral_version: '2.2.13', effective_mode: 'interact' },
    ];
    const agentBookmark = (snippet) => ({
        id: 1,
        kind: 'agent',
        key: '00000000000000000005',
        ref: 'sess-shared-id',
        agent_type: 'claude',
        title: 'Build Agent',
        snippet,
        saved_at: '2026-12-27T11:00:00Z',
        done_at: null,
    });
    const probeCalls = [];
    fetchHandler = async (u) => {
        if (u.pathname === '/api/remote/alpha/api/saved') return respondSaved([agentBookmark('from-alpha')], u);
        if (u.pathname === '/api/remote/beta/api/saved') return respondSaved([agentBookmark('from-beta')], u);
        if (u.pathname.includes('/chat') || u.pathname.includes('/api/sessions/history/')) {
            probeCalls.push(u.pathname + u.search);
            return Response.json({ found: true, index: 5 });
        }
        return Response.json({}, { status: 404 });
    };

    // Live on both Alpha and Beta with identical session_id.
    state.liveSessions = [
        { name: 'agent-alpha', agent_type: 'claude', session_id: 'sess-shared-id', server: 'alpha' },
        { name: 'agent-beta', agent_type: 'claude', session_id: 'sess-shared-id', server: 'beta' },
    ];
    saved.setSavedTab('open');
    await saved.loadSaved();
    const alphaIt = saved.findSavedItem('alpha:1');
    const betaIt = saved.findSavedItem('beta:1');
    assert.ok(alphaIt && betaIt, 'colliding bookmark id: 1 on alpha and beta both exist distinctly');
    const alphaFacts = saved.savedItemFacts(alphaIt);
    const betaFacts = saved.savedItemFacts(betaIt);
    assert.equal(alphaFacts.noopen, false);
    assert.equal(betaFacts.noopen, false);
    assert.equal(alphaFacts.open.text, 'Open agent');
    assert.equal(betaFacts.open.text, 'Open agent');
    assert.match(alphaFacts.open.name, /Alpha/);
    assert.match(betaFacts.open.name, /Beta/);

    const liveOpens = [];
    const historyOpens = [];
    globalThis.window.switchNavTab = () => {};
    globalThis.window.selectLiveSession = async (name, type, sid, srv) => { liveOpens.push({ name, type, sid, srv }); };
    const { historyServer } = await importUi('history_source');
    globalThis.window.selectHistorySession = async (sid, loc, entry) => { historyOpens.push({ sid, loc, source: historyServer(), entry }); };

    await saved.savedOpen(alphaIt);
    await saved.savedOpen(betaIt);
    assert.deepEqual(liveOpens, [
        { name: 'agent-alpha', type: 'claude', sid: 'sess-shared-id', srv: 'alpha' },
        { name: 'agent-beta', type: 'claude', sid: 'sess-shared-id', srv: 'beta' },
    ], 'live Cloud agent bookmarks route to their exact computer despite identical session_id & id');
    assert.ok(probeCalls.some(c => c.startsWith('/api/remote/alpha/api/sessions/live/agent-alpha/chat?')), 'probed alpha live chat');
    assert.ok(probeCalls.some(c => c.startsWith('/api/remote/beta/api/sessions/live/agent-beta/chat?')), 'probed beta live chat');

    // Ended on both Alpha and Beta with identical session_id.
    state.liveSessions = [];
    probeCalls.length = 0;
    await saved.loadSaved();
    const alphaEnded = saved.findSavedItem('alpha:1');
    const betaEnded = saved.findSavedItem('beta:1');
    assert.equal(saved.savedItemFacts(alphaEnded).noopen, false, 'ended Cloud agent is openable');
    assert.equal(saved.savedItemFacts(betaEnded).noopen, false, 'ended Cloud agent is openable');
    assert.equal(saved.savedItemFacts(alphaEnded).open.text, 'Open agent');
    assert.equal(saved.savedItemFacts(betaEnded).open.text, 'Open agent');

    await saved.savedOpen(alphaEnded);
    await saved.savedOpen(betaEnded);
    assert.deepEqual(historyOpens.map(h => ({ sid: h.sid, source: h.source, server: h.entry?.server })), [
        { sid: 'sess-shared-id', source: 'alpha', server: 'alpha' },
        { sid: 'sess-shared-id', source: 'beta', server: 'beta' },
    ], 'ended Cloud agent bookmarks bind historySource to their exact computer');
    assert.ok(probeCalls.some(c => c.startsWith('/api/remote/alpha/api/sessions/history/sess-shared-id?')), 'probed alpha history');
    assert.ok(probeCalls.some(c => c.startsWith('/api/remote/beta/api/sessions/history/sess-shared-id?')), 'probed beta history');

    // Shared computer bookmark is refused by savedOpen.
    const refused = await saved.savedOpen({ ...alphaEnded, server: 'gamma' });
    assert.equal(refused, false, 'shared/disallowed computer bookmark is refused by savedOpen');
}

// 6. savedInventoryChanged drops revoked source items, counts, and capped flag; onAccountForgotten + loadSeq drops stale reads.
{
    state.servers = [
        { id: 'm1', label: 'Owner One', owner: true, status: 'online', coral_version: '2.2.13', effective_mode: 'interact' },
        { id: 'm3', label: 'Owner Two', owner: true, status: 'online', coral_version: '2.2.13', effective_mode: 'interact' },
    ];
    const m1Items = Array.from({ length: 205 }, (_, i) => mkItem(i + 1, { snippet: `m1-${i + 1}` }));
    const m3Items = [mkItem(1, { snippet: 'm3-open' }), mkItem(2, { done: true, snippet: 'm3-done' })];
    fetchHandler = async (u) => {
        if (u.pathname === '/api/remote/m1/api/saved') return respondSaved(m1Items, u);
        if (u.pathname === '/api/remote/m3/api/saved') return respondSaved(m3Items, u);
        return Response.json({}, { status: 404 });
    };
    saved.setSavedTab('open');
    await saved.loadSaved();
    assert.deepEqual(saved.savedView().totals, { open: 206, done: 1 });
    assert.equal(saved.savedView().capped, true);

    // Downgrade m1 below 2.0.62 -> savedInventoryChanged drops m1's items, counts, and capped state.
    state.servers[0].coral_version = '2.0.61';
    saved.savedInventoryChanged();
    let v = saved.savedView();
    assert.deepEqual(v.totals, { open: 1, done: 1 }, 'revoked source counts removed');
    assert.equal(v.capped, false, 'capped cleared when capped source is revoked');
    assert.deepEqual(v.shown.map(i => i.server), ['m3']);

    // Stale loadCloud in flight must be discarded after forgetAccountMemory().
    let release;
    const gate = new Promise(r => { release = r; });
    fetchHandler = async (u) => {
        if (u.pathname === '/api/remote/m3/api/saved') {
            await gate;
            return respondSaved(m3Items, u);
        }
        return Response.json({}, { status: 404 });
    };
    const pending = saved.loadSaved();
    forgetAccountMemory();
    release();
    await pending;
    v = saved.savedView();
    assert.deepEqual(v.shown, [], 'stale load after forgetAccountMemory is dropped');
    assert.deepEqual(v.totals, { open: 0, done: 0 });
    assert.equal(v.capped, false);
    assert.deepEqual(v.down, []);
}

console.log('saved_cloud_states_29838_unit: ok');
