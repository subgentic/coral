// Task #22555 (Gemini NEEDS-MUST-6, Inbox mock v4; the pills went in task #22678): at 1280x800 the Needs you toolbar is one row under the tabs: the search, the quick-filter pills, Kind and the actions (Filters, Group by,
// Show tasks, the robot, Collapse) share one line, and the search keeps at least 10rem (inbox_header's minimum). Before the fix the empty .needs-tools span (its icons live in .nl-toolbar-actions)
// still took an 8 px gap, so the row came to 906 px on a 906 px line and the actions wrapped to a right-aligned second row. Twelve invented waiting agents, light and dark; state-only, no board.
// One Inbox top bar (task #22925): the actions box is display: contents, its buttons take the bar's slots, so the row's boxes are read through it.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;
(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const { settle, coralReady } = require('./helpers/wait').bind(ev);
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        await Emulation.setDeviceMetricsOverride({ width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
        await Page.navigate({ url: BASE + '/inbox/needs' }); await Page.loadEventFired(); await install(); await coralReady('startup', 'liveList', 'settings');
        await ev(`(async()=>{const {state}=await import((window.__coralStatic||'/static/')+'state.js'),m=await import((window.__coralStatic||'/static/')+'inbox_tab.js');const ago=n=>new Date(Date.now()-n*60000).toISOString();state.liveSessions=[1,2,3,4,5,6,7,8,9,10,11,12].map(i=>({name:'Agent '+i,session_id:'tb'+i,server:'local',agent_type:'claude',status:'idle',waiting_for_input:true,waiting_kind:i%3?'permission':'question',waiting_summary:'Wants to run: echo '+i,waiting_since:ago(i)}));m.updateInboxTab();return true})()`);
        await waitFor(`document.querySelectorAll('.needs-ledger .nl-row').length >= 12`, 'the twelve rows', 10000);
        for (const theme of ['light', 'dark']) {
            await ev(`document.documentElement.setAttribute('data-theme','${theme}');true`); await settle(400);
            const g = await ev(`(()=>{const row=document.querySelector('.needs-ledger-toolbar .list-bar-search-row.gt-toolbar'),rr=row.getBoundingClientRect(),kids=[...row.children].flatMap(c=>getComputedStyle(c).display==='contents'?[...c.children]:[c]).filter(c=>!c.matches('.inbox-needs-tabs')&&c.getClientRects().length&&getComputedStyle(c).position!=='absolute').map(c=>{const b=c.getBoundingClientRect();return {k:c.className.split(' ')[0],top:Math.round(b.top),left:Math.round(b.left),right:Math.round(b.right)}});return {kids,rowRight:Math.round(rr.right),search:Math.round(row.querySelector('input[type=search]').getBoundingClientRect().width),actions:!!row.querySelector(':scope > .nl-toolbar-actions'),controls:[...row.querySelectorAll(':scope > .nl-toolbar-actions button')].filter(b=>b.getClientRects().length).length,pills:[...row.querySelectorAll('.goals-chip')].filter(b=>b.getClientRects().length).length,over:document.documentElement.scrollWidth-innerWidth}})()`);
            const tops = g.kids.map(k => k.top);
            // inbox mock v4 (task #22678): the All / Unread / Questions pills are gone (Kind holds them), so the row is the search and the actions (Group by, Show tasks, Filters)
            assert.ok(g.actions && g.pills === 0 && g.controls >= 3 && g.kids.length >= 2 && Math.max(...tops) - Math.min(...tops) <= 4, `${theme}: the search and the actions are on one row at 1280x800, no pills: ` + JSON.stringify(g));
            assert.ok(g.kids.every(k => k.right <= g.rowRight + 1) && g.over <= 0, `${theme}: the row stays inside the toolbar, no sideways scroll: ` + JSON.stringify(g));
            assert.ok(g.search >= 158, `${theme}: the search keeps at least 10rem: ` + JSON.stringify(g));
        }
        console.log('PASS Needs you toolbar: one row at 1280x800 (the search and the actions, mock v4), the search at least 10rem');
    } finally { await client.close(); }
})().catch(e => { console.error(e); process.exit(1); });
