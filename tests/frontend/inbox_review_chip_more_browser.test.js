// #16619: review counts are lower bounds until all matching pages are loaded, including a filtered window.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const { coralReady } = require('./helpers/wait');
const { removeBoards } = require('./helpers/board_cleanup');
const BASE = require('./test_base').BASE;
const BOARD = 'qa-review-chip-more' + '-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    // #27875: first two files are read; the tab is unread-only, the header retains listed totals.
    // v19 (the approved Needs you mock): the counts are the list's "N items" line (a phone's "N · M new" count) and the Waiting on you tab; while files for review are still to read they are a lower bound, "N+" (#16619, #22206)
    const counts = `(() => { const sum = document.querySelector('#group-table-view .needs-ledger .nl-summary strong'), ph = document.querySelector('.nl-phone-count'), tab = document.querySelector('#group-table-view .inbox-needs-tab[data-needs-tab="you"] .inbox-needs-tab-count'); const vis = e => !!e && e.getClientRects().length > 0; return { items: vis(sum) ? sum.textContent.replace(/ items?$/, '') : vis(ph) ? ph.textContent.split(' · ')[0] : null, tab: tab ? tab.textContent.trim() : null }; })()`;
    const expect = async (n, label) => {
        await waitFor(`(() => { const c = ${counts}; return c.items === '${n}'; })()`,label,8000,counts);
    };
    const search = async q => {
        await ev(`(() => {const s=document.querySelector('#inbox-needs-search');s.value=${JSON.stringify(q)};s.dispatchEvent(new Event('input',{bubbles:true}));s.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true}));})()`);
    };
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({source:PRELOAD});
        for(const width of [1280,390]) {
            await Emulation.setDeviceMetricsOverride({width,height:900,deviceScaleFactor:1,mobile:width===390});
            await Page.navigate({url:BASE+'/'}); await Page.loadEventFired(); await install(); await coralReady(ev);
            await ev(`fetch('/api/board/${BOARD}/subscribe',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({subscriber_id:'Writer',job_title:'Writer'})}).then(r=>{if(!r.ok)throw new Error('subscribe '+r.status);})`);
            await ev(`(() => {const inner=window.fetch; window.__reviewItems=Array.from({length:3},(_,i)=>({id:(i+1).toString(16).padStart(64,'0'),name:i===2?'Plan Only.md':'Plan '+(i+1)+'.md',media_type:'text/markdown',created_at:new Date(Date.now()-i*60000).toISOString(),source:'upload',available:true,produced_by:'Writer',session_id:'writer',tags:['for review',...(i<2?['read']:[])],uri:'coral://artifacts/'+(i+1).toString(16).padStart(64,'0')}));
                window.fetch=(u,o={})=>{const url=new URL(String(u && u.url || u),location.href);
                    if(url.pathname==='/api/team-artifacts'){url.searchParams.set('limit',String(Math.min(2,Number(url.searchParams.get('limit')||50))));const page=window.__reviewFixturePage(url,location.href,{'${BOARD}':window.__reviewItems});return Promise.resolve(Response.json(page));}
                    if(url.pathname==='/api/operator-asks')return Promise.resolve(Response.json([]));
                    return inner(u,o);};
                localStorage.removeItem('coral-inbox-needs-filters'); T.state.liveSessions=[];T.state.servers=[];T.state.settings.inbox_welcome='off'; })()`);
            await ev(`window.switchNavTab('hub-inbox'); import((window.__coralStatic||'/static/')+'inbox_tab.js').then(m=>m.selectInboxTab('needs')).then(()=>import((window.__coralStatic||'/static/')+'inbox_reviews.js')).then(m=>m.refreshReviews(true)).then(()=>true)`);
            await expect('2+',width+' first page is a lower bound');
            assert.equal((await ev(counts)).tab, '0+', width+' the tab preserves the unread lower bound at zero while more pages remain');
            await search('Only');
            await expect('1',width+' complete filtered result stays exact despite unfinished global pages');
            await search('');
            await expect('2+',width+' unfiltered count remains partial');
            await waitFor(`!!document.querySelector('#group-table-view [data-review-more]')`,'unfiltered Show more',5000);
            await ev(`document.querySelector('#group-table-view [data-review-more]').click();true`);
            await expect('3',width+' final global page removes plus');
            assert.equal((await ev(counts)).tab, '1', width+' tab counts one unread while the header retains three total items');
            await search('Plan');
            await expect('2+',width+' filtered pages use their own lower bound despite complete global pages');
            await waitFor(`!!document.querySelector('#group-table-view .inbox-more-files button')`,'filtered Show more',5000);
            await ev(`document.querySelector('#group-table-view .inbox-more-files button').click();true`);
            await expect('3',width+' final filtered page removes plus');
        }
        console.log('PASS review and All chips distinguish partial and complete pages, globally and under search');
    } finally { await removeBoards(ev,[BOARD]).catch(()=>{}); await client.close(); }
})().catch(e=>{console.error(e);process.exit(1);});
