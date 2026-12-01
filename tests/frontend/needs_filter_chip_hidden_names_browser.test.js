// #23514: the shared Needs you chip writes out hidden name characters, keeping raw filter identity.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const { coralReady } = require('./helpers/wait');
const BASE = require('./test_base').BASE;
const RAW = 'De\u202Ev\u200B', MARKED = 'De<U+202E>v<U+200B>';
(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const errors=[];
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({source:PRELOAD});
        for (const width of [1280,390]) {
            await Emulation.setDeviceMetricsOverride({width,height:900,deviceScaleFactor:1,mobile:width===390});
            await Emulation.setTouchEmulationEnabled({enabled:width===390});
            await Page.navigate({url:BASE}); await Page.loadEventFired(); await install(); await coralReady(ev);
            await ev(`(async()=>{const root=window.__coralStatic||'/static/';const NF=await import(root+'needs_filters.js');NF.saveFilters({...NF.EMPTY,agent:${JSON.stringify(RAW)}});})()`);
            await Page.navigate({url:BASE}); await Page.loadEventFired(); await install(); await coralReady(ev);
            await ev(`(async()=>{
                const root=window.__coralStatic||'/static/';
                const {state}=await import(root+'state.js');state.settings={...state.settings,inbox_welcome:'off'};
                const asks=[{board:'hidden-team',kind:'ask',id:81,asker:${JSON.stringify(RAW)},text:'@Operator Keep this filtered question?',at:new Date().toISOString()},
                    {board:'hidden-team',kind:'ask',id:82,asker:'Other agent',text:'@Operator Show this question after clearing?',at:new Date().toISOString()}];
                const previous=window.fetch.bind(window);
                window.fetch=(u,o)=>new URL(String(u&&u.url||u),location.origin).pathname==='/api/operator-asks'?Promise.resolve(new Response(JSON.stringify(asks),{headers:{'Content-Type':'application/json'}})):previous(u,o);
                window.switchNavTab('hub-inbox');await (await import(root+'inbox_tab.js')).selectInboxTab('needs');
            })()`);
            await waitFor(`!!document.querySelector('#group-table-view .nl-filter-chip') && document.querySelector('#group-table-view')?.textContent.includes('Keep this filtered question?')`,`${width}: raw-name filter matches its question`);
            const state=await ev(`(async()=>{
                const root=window.__coralStatic||'/static/';const NF=await import(root+'needs_filters.js');
                const b=document.querySelector('#group-table-view .nl-filter-chip');return {label:b.querySelector('.nl-filter-chip-text').textContent,aria:b.getAttribute('aria-label'),visible:!!b.getClientRects().length,raw:NF.loadFilters().agent,other:document.getElementById('group-table-view').textContent.includes('Show this question after clearing?')};
            })()`);
            if(state.label!==`Agent: ${MARKED}`) errors.push(`${width}: chip label ${JSON.stringify(state.label)}`);
            if(state.aria!==`Remove filter Agent: ${MARKED}`) errors.push(`${width}: chip aria ${JSON.stringify(state.aria)}`);
            assert.equal(state.raw,RAW,'display masking preserves stored raw name');
            assert.equal(state.other,false,'the raw filter excludes the other asker');
            if(width===390) assert.equal(state.visible,true,'phone active filter is visible');
            // The same chip callback is kept on desktop; its row is displayed on phone widths.
            await ev(`document.querySelector('#group-table-view .nl-filter-chip').click();true`);
            await waitFor(`document.getElementById('group-table-view')?.textContent.includes('Show this question after clearing?')`,`${width}: chip clears the raw filter`);
            assert.equal(await ev(`import((window.__coralStatic||'/static/')+'needs_filters.js').then(NF=>NF.loadFilters().agent)`),'');
        }
        assert.deepEqual(errors,[],'Needs you chips expose hidden agent-name characters');
        console.log('PASS hidden names in Needs you filter chips at 1280 and 390, with raw matching/removal unchanged');
    } finally {await client.close();}
})().catch(e=>{console.error(e);process.exit(1);});
