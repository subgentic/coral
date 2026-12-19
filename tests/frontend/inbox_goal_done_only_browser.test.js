// A team that finished: the Inbox's Goals folder opens on Active, and the only goal is Done (#27950, beta walk 27943). The folder does not say "No goals yet" then: it names the filter and offers Show all.
const { POPULATED_CHAT_COUNTS } = require('./helpers/populated_chat_counts');
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;
const { FOLDER_ROWS } = require('./helpers/folder_rows');

const GOALS = [{ id: 1, board_id: 'team-a', title: 'Packing list app', outcome: 'It works', state: 'done', driver: 'Orchestrator', updated_at: '2026-12-19T04:07:00Z', rollup: { done: 2, active: 0, blocked: 0, queued: 0 } }];

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const { settle, coralReady } = require('./helpers/wait').bind(ev);
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        await Emulation.setDeviceMetricsOverride({ width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
        await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install();
        await coralReady('startup', 'liveList', 'settings'); await ev(POPULATED_CHAT_COUNTS);
        await ev(`try { localStorage.removeItem('coral-inbox-goals-filters'); } catch {} true`);
        await ev(`(() => { const R = window.fetch; window.fetch = (u, o) => /\\/api\\/goals(\\?|$)/.test(String(u)) ? Promise.resolve(new Response(JSON.stringify({ goals: ${JSON.stringify(GOALS)}.filter(g => /[?&]state=[^&]*(done|all)/.test(String(u)) || g.state !== 'done'), state_counts: { proposed: 0, active: 0, blocked: 0, done: 1, dropped: 0 } }), { status: 200, headers: { 'Content-Type': 'application/json' } })) : R(u, o); return true; })()`);
        await ev(`window.switchNavTab('hub-inbox'); true`);
        await waitFor(`document.querySelectorAll('.view-list-item').length > 3`, 'the folders', 10000);
        await ev(`document.querySelector('.view-list-item[data-key="goals"]').click(); true`);
        await settle(1500);
        const main = () => ev(`(document.getElementById('group-table-view') || document.body).textContent.replace(/\\s+/g, ' ').trim()`);
        const text = await main();
        const fails = [];
        if (/No goals yet/.test(text)) fails.push('says "No goals yet" while a Done goal exists');
        if (!/No active goals/.test(text)) fails.push('does not name the Active filter ("No active goals")');
        const showAll = await ev(`[...document.querySelectorAll('#group-table-view button')].find(b => /^Show all( 1)?$/.test(b.textContent.trim()))?.textContent || ''`);
        if (!showAll) fails.push('offers no Show all button');
        if (fails.length) throw new Error('GOALS ' + fails.join('; ') + ' :: ' + text.slice(0, 300));
        await ev(`[...document.querySelectorAll('#group-table-view button')].find(b => /^Show all/.test(b.textContent.trim())).click(); true`);
        await waitFor(`/Packing list app/.test((document.getElementById('group-table-view') || document.body).textContent)`, 'Show all lists the done goal', 8000);
        console.log('PASS');
    } finally { try { await client.close(); } catch (e) {} }
})().catch(e => { console.error(e.message || e); process.exit(1); });
