// The sidebar's Goals count is the same on every Inbox page (#22338, beta walk A; Artifacts #22360, walk D): a page opened on Saved, Activity or Artifacts said 0 while a goal was open (1 on Needs you and Goals),
// because only Goals and Needs you read the goals. Now every Inbox page reads them, and a goal that opens while the person is on Activity is counted when the goals change
// counter moves (/ws/coral goals_brief, published here through goals_feed.publishGoalsBrief as in inbox_goals_count_live). The goals list is stood in at its fetch. 1280 px (the sidebar).
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;
const { coralReady } = require('./helpers/wait');

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const S = `(window.__coralStatic || '/static/')`;
    const stub = `(() => { const o = window.fetch, json = b => Promise.resolve(new Response(JSON.stringify(b), { status: 200, headers: { 'Content-Type': 'application/json' } }));
        const goal = id => ({ id, board_id: 'team-a', title: 'Goal ' + id, outcome: 'o', state: 'active', rollup: { done: 0, active: 1, blocked: 0, queued: 0, total: 1 }, updated_at: new Date().toISOString() });
        window.__open = 1; window.fetch = (url, opts = {}) => { const u = new URL(String(url && url.url ? url.url : url), location.origin);
            if (u.pathname === '/api/goals') return json({ goals: u.searchParams.get('state') ? [] : Array.from({ length: window.__open }, (_, i) => goal(i + 1)), has_more: false });
            return o(url, opts); }; })();`;
    const count = `(() => { const b = [...document.querySelectorAll('button.view-list-item')].find(x => /^(flag)?Goals\\d*$/.test(x.textContent.replace(/\\s+/g, ''))); return b ? b.textContent.replace(/\\s+/g, '').replace(/^(flag)?Goals/, '') : null; })()`;
    const go = f => ev(`import(${S} + 'inbox_tab.js').then(m => m.selectInboxTab('${f}')).then(() => true)`);
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD + ';' + stub });
        await Emulation.setDeviceMetricsOverride({ width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
        await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev, 'startup', 'settings');
        await ev(`window.switchNavTab('hub-inbox'); true`); await go('saved');
        await waitFor(`${count} === '1'`, 'a page opened on Saved counts the open goal', 8000).catch(async e => { throw new Error(`${e.message}: the sidebar says Goals ${JSON.stringify(await ev(count))}`); });
        await go('activity'); assert.equal(await ev(count), '1', 'Activity says the same');
        const brief = (open, seq) => ev(`import(${S} + 'goals_feed.js').then(m => { m.publishGoalsBrief({ 'team-a': { open: ${open}, seq: ${seq} } }); return true; })`);
        await brief(1, 1); await ev(`window.__open = 2; true`); await brief(2, 2); // a second goal opens while the person is on Activity: the frame's counter moves
        await waitFor(`${count} === '2'`, 'the goal that opened on Activity is counted when the counter moves', 8000).catch(async e => { throw new Error(`${e.message}: the sidebar says Goals ${JSON.stringify(await ev(count))}`); });
        for (const f of ['needs', 'saved', 'goals']) { await go(f); assert.equal(await ev(count), '2', `${f} says the same`); }
        // a page opened on Artifacts (task #22360, beta walk D: 0 there while Goals said 5), by its address and by the folder, and a goal that opens while it is on screen
        for (const how of ['address', 'folder']) {
            await Page.navigate({ url: BASE + (how === 'address' ? '/inbox/artifacts' : '/') }); await Page.loadEventFired(); await install(); await coralReady(ev, 'startup', 'settings');
            if (how === 'folder') { await ev(`window.switchNavTab('hub-inbox'); true`); await go('artifacts'); }
            await waitFor(`!!document.querySelector('.view-list-item[data-key="artifacts"][aria-current]:not([aria-current="false"])')`, `${how}: the Artifacts page is open`, 8000).catch(async e => { throw new Error(`${e.message}: ${await ev(`location.pathname + ' ' + JSON.stringify([...document.querySelectorAll('.view-list-item')].map(b => [b.dataset.key, b.getAttribute('aria-current')]))`)}`); });
            await waitFor(`${count} === '1'`, `${how}: a page opened on Artifacts counts the open goal`, 8000).catch(async e => { throw new Error(`${e.message}: the sidebar says Goals ${JSON.stringify(await ev(count))}`); });
            await brief(1, 1); await ev(`window.__open = 2; true`); await brief(2, 2);
            await waitFor(`${count} === '2'`, `${how}: the goal that opened on Artifacts is counted`, 8000).catch(async e => { throw new Error(`${e.message}: the sidebar says Goals ${JSON.stringify(await ev(count))}`); });
        }
        console.log('PASS the sidebar Goals count is the same on Saved, Activity, Artifacts, Needs you and Goals, and follows a new goal on Activity and Artifacts');
    } finally { await client.close(); }
})().catch(e => { console.error(e); process.exit(1); });
