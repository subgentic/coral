// #22362 (walk E): one computer that refuses or fails the goals read must not blank the Goals folder. This computer answered with two active goals; box-2 answers 500 or 403. The list shows the two goals,
// the folder says 2, and when no computer answers the list says so instead of "No open goals". At 1280 and 390. The reads are stood in (fetch); no board is touched.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;
const { coralReady } = require('./helpers/wait');

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        for (const [width, mobile] of [[1280, false], [390, true]]) {
            await Emulation.setDeviceMetricsOverride({ width, height: 900, deviceScaleFactor: 1, mobile }); await Emulation.setTouchEmulationEnabled({ enabled: mobile });
            for (const [name, localAnswers, remoteStatus] of [['box-2 answers 500', true, 500], ['box-2 refuses with 403', true, 403], ['no computer answers', false, 500]]) {
                const label = `${width}: ${name}`;
                await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev, 'startup', 'liveList', 'liveListLoaded', 'settings');
                await ev(`(async () => {
                    const { state } = await import((window.__coralStatic || '/static/') + 'state.js');
                    state.hub = true; state.servers = [{ id: 'local', status: 'online' }, { id: 'box-2', status: 'online' }];
                    try { localStorage.removeItem('coral-inbox-goals-filters'); } catch {}
                    const original = fetch;
                    window.fetch = (url, opts = {}) => {
                        const p = new URL(String(url), location.origin).pathname, remote = p.startsWith('/api/remote/box-2/');
                        const json = (body, status = 200) => Promise.resolve(new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } }));
                        if (p.endsWith('/api/goals')) {
                            if (remote || !${localAnswers}) return json({ error: 'no' }, ${remoteStatus});
                            return json({ goals: [1, 2].map(i => ({ id: i, board_id: 'team-a', title: 'Goal ' + i, state: 'active', updated_at: '2026-11-28T10:0' + i + ':00Z', rollup: { done: 0, active: 0, blocked: 0, queued: 0 } })) });
                        }
                        return original(url, opts);
                    };
                    return true;
                })()`);
                await ev(`window.switchNavTab('hub-inbox'); true`);
                await waitFor(`!!document.querySelector('.view-list-item[data-key="goals"], .view-list select')`, `${label}: the folders`, 10000);
                if (mobile) await ev(`(() => { const s = document.querySelector('.view-list select'); s.value = 'goals'; s.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`);
                else await ev(`document.querySelector('.view-list-item[data-key="goals"]').click(); true`);
                if (localAnswers) {
                    await waitFor(`/Goal 1/.test(document.getElementById('group-table-view').innerText) && /Goal 2/.test(document.getElementById('group-table-view').innerText)`, `${label}: the two goals this computer answered are listed`, 10000);
                    const count = await ev(`(document.querySelector('.view-list-item[data-key="goals"]') || {}).textContent || ''`);
                    if (!mobile) assert.ok(/Goals\s*2$/.test(count.replace(/flag/, '')), `${label}: the folder says 2 (${count})`);
                    assert.ok(!/No open goals/.test(await ev(`document.getElementById('group-table-view').innerText`)), `${label}: not "No open goals"`);
                } else {
                    await waitFor(`/did not answer/.test(document.getElementById('group-table-view').innerText)`, `${label}: the list says a computer did not answer`, 10000);
                    assert.ok(!/No open goals/.test(await ev(`document.getElementById('group-table-view').innerText`)), `${label}: not "No open goals"`);
                }
            }
        }
        console.log('PASS one computer down does not blank the Goals folder');
    } finally { await client.close(); }
})().catch(e => { console.error(e); process.exitCode = 1; });
