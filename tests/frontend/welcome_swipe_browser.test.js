// #18764: the Getting started items are ordinary Needs rows; one Dismiss removes one and tells no agent (the ledger, #22094, has no swipe: needs_phone_rows).
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const { coralReady } = require('./helpers/wait');
const { installGuard, reached } = require('./helpers/silent_dismiss');
(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        await Emulation.setDeviceMetricsOverride({ width:390,height:844,deviceScaleFactor:1,mobile:true });
        await Emulation.setTouchEmulationEnabled({ enabled:true });
        await Page.navigate({ url:process.env.CORAL_TEST_URL+'/' }); await Page.loadEventFired(); await install(); await coralReady(ev);
        await ev(`window.__puts=[]; const orig=window.fetch.bind(window);window.fetch=(u,o={})=>{
            if(String(u).includes('/api/settings') && o.method==='PUT'){window.__puts.push(JSON.parse(o.body));return Promise.resolve(new Response('{"ok":true}',{status:200,headers:{'Content-Type':'application/json'}}));}
            return orig(u,o);
        };T.state.settings={...T.state.settings,inbox_welcome:'on',inbox_welcome_done:''};T.state.liveSessions=[];T.state.servers=[];true`);
        await installGuard(ev);
        await ev(`window.switchNavTab('hub-inbox');import((window.__coralStatic||'/static/')+'inbox_tab.js').then(m=>{m.updateInboxTab();return m.selectInboxTab('needs');}).then(()=>true)`);
        // #22094: the items are Needs ledger rows (article.nl-row keyed welcome:<id>); the ledger retired the row swipe by design (needs_phone_rows), so a dismissible row is one whose More menu has Dismiss.
        const W = '#group-table-view .nl-row[data-needs-key*="welcome:"]';
        await waitFor(`document.querySelectorAll('${W}').length===5`,'five Getting started rows',8000);
        assert.equal(await ev(`!document.querySelector('.inbox-getting-started') && !document.querySelector('button[aria-label="Dismiss Getting started"]')`),true,'no separate block and no Dismiss all');
        // the shared row (task #22479): a row's actions are its model's; the ⋯ menu is built when it is opened, so the count reads the model
        assert.equal(await ev(`import((window.__coralStatic||'/static/')+'inbox_row.js').then(m=>[...document.querySelectorAll('${W}')].filter(r=>{const x=m.modelOf(r);return [...(x.actions||[]),...(x.more||[])].flatMap(a=>a.menu||[a]).some(a=>a.label==='Dismiss');}).length)`),4,'each row but the welcome has its own Dismiss');
        // Dismiss on one row: that item is remembered done, the other four stay, and the count follows. Nothing is sent to an agent.
        await ev(`(() => { const r = document.querySelector('#group-table-view .nl-row[data-needs-key$="welcome:asks"]'); const d = [...r.querySelectorAll('.ir-hover button')].find(b => /^Dismiss/.test(b.getAttribute('aria-label') || '')); (d || r.querySelector('.ir-more')).click(); return true; })()`);
        await waitFor(`!!document.querySelector('#group-table-view .nl-row[data-needs-key$="welcome:asks"] .menu-item') || document.querySelectorAll('${W}').length===4`,'the Dismiss is drawn or the menu opens',8000);
        await ev(`(() => { const r = document.querySelector('#group-table-view .nl-row[data-needs-key$="welcome:asks"]'); const b = r && [...r.querySelectorAll('.menu-item')].find(b=>b.textContent.trim()==='Dismiss'); if (b) b.click(); return true; })()`);
        await waitFor(`document.querySelectorAll('${W}').length===4`,'one row dismissed',8000);
        assert.equal(await ev(`window.__puts.some(x=>/asks/.test(x.inbox_welcome_done||''))`),true,'the dismissal is remembered in the settings');
        assert.deepEqual(await reached(ev),[],'dismissal sends nothing to an agent');
        assert.equal(await ev(`window.__puts.some(x=>/asks/.test(x.inbox_welcome_dismissed||''))`),true,'the dismissal is also on the dismissed list (#17410): Settings > Inbox lists it, and the Activity row names it');
        assert.equal(await ev(`[...document.querySelectorAll('.toast')].some(t=>/Dismissed: How agents ask you for things/.test(t.textContent)&&/Undo/.test(t.textContent))`),true,'the Dismiss says so with Undo (#17410)');
        console.log('PASS Getting started rows dismiss one at a time');
    } finally { await client.close(); }
})().catch(e=>{console.error(e);process.exit(1);});
