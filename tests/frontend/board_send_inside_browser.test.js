// The approved phone composer (#26219): a joined input/picture pill beside a separate rounded Send button.
// Table and Chat retain 44px targets, an 8px gap and viewport containment at 390px. Real board on the isolated server.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const { removeBoards } = require('./helpers/board_cleanup');
const BASE = require('./test_base').BASE;
const { coralReady } = require('./helpers/wait');

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const B = 'send-inside-' + Date.now().toString(36);
    const api = (m, p, body) => ev(`fetch(${JSON.stringify(p)}, { method: ${JSON.stringify(m)}, headers: { 'Content-Type': 'application/json' }, body: ${body === undefined ? 'undefined' : JSON.stringify(JSON.stringify(body))} }).then(r => r.status)`);
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD }); await Emulation.setFocusEmulationEnabled({ enabled: true });
        await Emulation.setDeviceMetricsOverride({ width: 390, height: 844, deviceScaleFactor: 1, mobile: true }); await Emulation.setTouchEmulationEnabled({ enabled: true });
        await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev);
        assert.equal(await api('POST', `/api/board/${B}/subscribe`, { subscriber_id: 'Boss', job_title: 'Orchestrator', session_name: 'boss-s' }), 200);
        assert.equal(await api('POST', `/api/board/${B}/messages`, { subscriber_id: 'Boss', content: 'Hello.' }), 200);
        await Page.navigate({ url: `${BASE}/team/${B}/messages` }); await Page.loadEventFired(); await install(); await coralReady(ev);
        await waitFor(`!!document.querySelector('.mb-post-send-btn') && document.querySelector('.mb-post-send-btn').getClientRects().length > 0`, 'the composer', 15000);
        // #26219's approved phone mock: the text/picture pill and Send are separate.
        const measure = () => ev(`(() => { const b = document.querySelector('.mb-post-send-btn'), input = document.querySelector('.mb-post-card > .field-pictures'), picker = document.querySelector('.mb-post-card > .ac-picker'); const r = b.getBoundingClientRect(), i = input.getBoundingClientRect(), p = picker.getBoundingClientRect(); return { table: !!document.querySelector('.mb-board:has(.mb-table)'), round: parseFloat(getComputedStyle(b).borderTopRightRadius), height:r.height, width:r.width, gap:r.left-p.right, joined:Math.abs(i.right-p.left)<=1, within:r.left>=0&&r.right<=innerWidth&&r.top>=0&&r.bottom<=innerHeight }; })()`);
        const check = (g, table) => { assert.equal(g.table, table); assert.ok(g.round > 0 && g.height >= 44 && g.width >= 44 && g.gap >= 7 && g.joined && g.within, 'the rounded Send target sits beside the joined input/picture pill without overlap: ' + JSON.stringify(g)); };
        check(await measure(), true);
        await ev(`[...document.querySelectorAll('.mb-view-btn')].find(b => b.textContent === 'Chat').click(); true`);
        await waitFor(`!document.querySelector('.mb-board:has(.mb-table)') && !!document.querySelector('.mb-post-send-btn') && document.querySelector('.mb-post-send-btn').getClientRects().length > 0 && document.querySelector('.mb-post-send-btn').getAnimations().length === 0`, 'the Chat composer, its Send done easing from the Table\'s (.btn transitions its size and corners)', 10000);
        check(await measure(), false);
        console.log('PASS');
    } finally { try { await removeBoards(ev, [B]); } catch (e) {} try { await client.close(); } catch (e) {} }
})().catch(e => { console.error(e); process.exit(1); });
