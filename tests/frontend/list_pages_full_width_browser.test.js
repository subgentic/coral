// The new list pages take the full pane (Operator 2026-11-28 17:14Z, #22177): Activity, Goals and Saved (Needs you is needs_full_width_browser's) have no 880 px / 55rem cap, so each list is as wide as its pane at 1280 and 1920 (and fits at 390).
// Real isolated server: a goal, a closed goal (an Activity row), a task for the Operator and a saved message give each page its rows.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const { coralReady } = require('./helpers/wait');
const { removeBoards } = require('./helpers/board_cleanup');
const BASE = require('./test_base').BASE;

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const B = 'lw-' + Date.now().toString(36);
    const failures = []; let savedId = 0;
    const check = (ok, what) => { if (!ok) failures.push(what); };
    const api = (method, p, body) => ev(`fetch(${JSON.stringify(p)}, { method: ${JSON.stringify(method)}, headers: { 'Content-Type': 'application/json' }, body: ${body ? JSON.stringify(JSON.stringify(body)) : 'undefined'} }).then(async r => ({ status: r.status, body: await r.json().catch(() => ({})) }))`);
    const PAGES = [
        { key: 'activity', root: '.al-days', rows: '.al-days .al-row' },
        { key: 'goals', root: '.goal-decision-tracker', rows: '.goal-decision-tracker .gl-row, .goal-decision-tracker .list-row' },
        { key: 'saved', root: '.saved-ledger', rows: '.saved-ledger > *' },
    ];
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        await Emulation.setDeviceMetricsOverride({ width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
        await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev, 'startup', 'settings');
        assert.ok((await api('POST', `/api/board/${B}/subscribe`, { subscriber_id: 'Boss', job_title: 'Orchestrator' })).status < 300);
        const g = await api('POST', `/api/board/${B}/goals`, { subscriber_id: 'Operator', title: 'A goal for the width check ' + B, outcome: 'o', done_when: 'd' }); assert.equal(g.status, 201, JSON.stringify(g));
        const gid = g.body.id || g.body.goal.id;
        assert.ok((await api('POST', `/api/board/${B}/tasks`, { subscriber_id: 'Operator', title: 'A task for the Operator', goal_id: gid, assigned_to: 'Operator', created_by: 'Operator', priority: 'medium' })).status < 300);
        const g2 = await api('POST', `/api/board/${B}/goals`, { subscriber_id: 'Operator', title: 'A closed goal ' + B, outcome: 'o', done_when: 'd' }); const id2 = g2.body.id || g2.body.goal.id;
        assert.equal((await api('POST', `/api/board/${B}/goals/${id2}/close`, { subscriber_id: 'Operator', reason: 'done' })).status, 200);
        const msg = await api('POST', `/api/board/${B}/messages`, { subscriber_id: 'Boss', content: 'A message for the width check' }); assert.ok(msg.status < 300, JSON.stringify(msg));
        const saved = await api('POST', '/api/saved', { agent_type: 'claude', said_at: '2026-10-17T08:00:00Z', kind: 'board', ref: B, key: String(msg.body.id), team: B, title: 'A saved message ' + B, snippet: 'for the width check' });
        check(saved.status === 200, 'a saved message was added: ' + JSON.stringify(saved));
        savedId = saved.body && saved.body.id;
        for (const [w, h, mobile] of [[1280, 900, false], [1920, 1000, false], [390, 844, true]]) {
            const at = `${w}: `;
            await Emulation.setDeviceMetricsOverride({ width: w, height: h, deviceScaleFactor: 1, mobile }); await Emulation.setTouchEmulationEnabled({ enabled: mobile });
            for (const p of PAGES) {
                await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev, 'startup', 'liveList', 'liveListLoaded', 'settings');
                await ev(`localStorage.removeItem('coral.inbox.tab'); window.switchNavTab('hub-inbox'); import((window.__coralStatic || '/static/') + 'inbox_sidebar.js').then(m => m.openInboxGroup(${JSON.stringify(p.key)})).then(() => true)`);
                await waitFor(`document.querySelector('#group-table-view ${p.root.split(',')[0]}') && document.querySelectorAll('#group-table-view ${p.rows.split(',')[0]}').length >= 1`, `${at}${p.key}: the list has rows`, 15000);
                if (mobile && p.key === 'activity') { const e = await ev(`(() => { const L = s => { const n = document.querySelector('#group-table-view ' + s); return n ? Math.round(n.getBoundingClientRect().left) : null; }; return { search: L('.list-bar-search-row'), banner: L('.al-sum'), dayHead: L('.al-date-head'), list: L('.al-list') }; })()`); check(e.search != null && e.list != null && e.banner === e.search && e.dayHead === e.search && e.list === e.search, `${at}activity: the search, the banner, the day heads and the list share one left edge (#22226): ${JSON.stringify(e)}`); }
                const m = await ev(`(() => { const root = document.querySelector('#group-table-view ${p.root}'), pane = document.getElementById('group-table-view'), inner = (el, w) => { const c = getComputedStyle(el); return w - parseFloat(c.paddingLeft) - parseFloat(c.paddingRight); }; /* the pane's room is what its scrollbar leaves (a long feed has one) */ return { list: Math.round(root.getBoundingClientRect().width), parent: Math.round(inner(root.parentElement, root.parentElement.getBoundingClientRect().width)), pane: Math.round(inner(pane, pane.clientWidth)), over: document.documentElement.scrollWidth > innerWidth + 1 }; })()`);
                check(m.list >= m.parent - 2, `${at}${p.key}: the list fills its parent (no cap): ${JSON.stringify(m)}`);
                check(!mobile ? m.parent >= m.pane - 2 : true, `${at}${p.key}: no parent between the list and the pane caps it: ${JSON.stringify(m)}`);
                if (w === 1920) check(m.list >= m.pane - 2, `${at}${p.key}: the list's width equals the pane's at 1920: ${JSON.stringify(m)}`);
                check(!m.over, `${at}${p.key}: no sideways scroll: ${JSON.stringify(m)}`);
            }
        }
    } catch (e) { failures.push(e && e.stack || String(e)); }
    try { if (savedId) await api('DELETE', `/api/saved/${savedId}`); } catch { /* cleanup */ }
    await removeBoards(ev, [B]).catch(() => {});
    try { client.close(); } catch { /* closing */ }
    if (failures.length) { for (const f of failures) console.error(f); process.exit(1); }
    console.log('list_pages_full_width_browser: ok');
})().catch(e => { console.error(e && e.stack || e); process.exit(1); });
