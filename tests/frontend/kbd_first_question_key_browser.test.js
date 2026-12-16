// #26470: fresh Needs you question rows accept R and A before any navigation key loads the map. Since task #27128 a question's Approve is in the question it opens: R opens it to reply, A opens it at its Approve.
// Real Inbox rendering and dialog; the question read is stubbed and no decision is sent.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const { coralReady } = require('./helpers/wait');
const BASE = require('./test_base').BASE;
(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const failures = [];
    try {
        await Page.enable(); await Emulation.setFocusEmulationEnabled({enabled:true}); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        for (const width of [1280, 390]) for (const letter of ['r','a']) {
            await Emulation.setDeviceMetricsOverride({ width,height:800,deviceScaleFactor:1,mobile:width===390 });
            await Page.navigate({ url:BASE+'/' }); await Page.loadEventFired(); await install(); await coralReady(ev);
            await ev(`(async()=>{
                window.__writes=0;
                const real=window.fetch.bind(window);
                window.fetch=(u,o={})=>{
                    if(new URL(String(u),location.href).pathname==='/api/operator-asks')return Promise.resolve(Response.json([{board:'cold-question',kind:'ask',id:41,key:41,asker:'Writer',text:'@Operator Approve the cold-key proof?',at:'2026-12-14T09:00:00Z',buttons:[{id:1,label:'Yes',action:'reply',state:'pending'},{id:2,label:'No',action:'reply',state:'pending'}]}]));
                    if(o.method==='POST'&&String(u).includes('/api/board/')){window.__writes++;return Promise.resolve(Response.json({error:'No decisions in this test'},{status:500}));}
                    return real(u,o);
                };
                window.switchNavTab('hub-inbox');
                await (await import((window.__coralStatic||'/static/')+'operator_asks.js')).refreshOperatorAsks(true);
                await (await import((window.__coralStatic||'/static/')+'inbox_tab.js')).selectInboxTab('needs');
                return true;
            })()`);
            const row = `[...document.querySelectorAll('#group-table-view .ir-row')].find(r=>r.textContent.includes('Approve the cold-key proof?'))`;
            await waitFor(`!!(${row})&&(${row}).getClientRects().length>0&&!(${row}).querySelector('.inbox-approve-action')`,'the real question row, its Approve not on the row');
            assert.equal(await ev(`performance.getEntriesByType('resource').some(r=>r.name.includes('/kbd_areas.js'))`),false,'fresh page has not loaded keyboard areas');
            await ev(`(${row}).focus();true`);
            assert.equal(await ev(`document.activeElement===(${row})`),true,'the visible question row has focus before the first key');
            await client.Input.dispatchKeyEvent({type:'keyDown',key:letter,code:'Key'+letter.toUpperCase(),windowsVirtualKeyCode:letter.toUpperCase().charCodeAt(0),text:letter});
            await client.Input.dispatchKeyEvent({type:'keyUp',key:letter,code:'Key'+letter.toUpperCase(),windowsVirtualKeyCode:letter.toUpperCase().charCodeAt(0)});
            try {
                await waitFor(letter==='r'?`!!document.querySelector('dialog.inbox-ask-dialog[open] textarea')`:`[...(document.querySelector('dialog.inbox-ask-dialog[open]')?.querySelectorAll('.inbox-ask-offers-list button')||[])].some(b=>b.textContent.trim()==='Approve')`,'first '+letter+(letter==='r'?' opens the reply box':' opens the question at its Approve'));
            } catch (e) { failures.push(width+': '+e.message+' '+await ev(`JSON.stringify({focus:document.activeElement.outerHTML.slice(0,250),loaded:performance.getEntriesByType('resource').some(r=>r.name.includes('/kbd_areas.js')),rowConnected:!!(${row})})`)); }
            assert.equal(await ev(`window.__writes`),0,'R opens a draft and A only confirms, never sends');
        }
        assert.deepEqual(failures,[]);
        console.log('PASS first R opens the reply box; first A opens the question at its Approve, without F6 or arrow warmup');
    } finally { await client.close(); }
})().catch(e=>{console.error(e);process.exit(1);});
