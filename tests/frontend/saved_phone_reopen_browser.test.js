// #26558: done Saved messages can be reopened from a phone row and item menu, locally and through a Hub.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const { setupHubWorld, BASE } = require('./helpers/hub_world');
const { coralReady } = require('./helpers/wait');
(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const failures = [], shot = require('./helpers/scene_shots')(Page, 'saved-reopen');
    const S = `(window.__coralStatic || '/static/')`;
    let preload;
    try {
        await Page.enable();
        for (const mode of ['local', 'hub', 'hub-closed', 'hub-done-only']) {
            if (mode === 'local') {
                preload = (await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD })).identifier;
                await Emulation.setDeviceMetricsOverride({ width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
                await Emulation.setTouchEmulationEnabled({ enabled: true });
            } else if (mode === 'hub') {
                await Page.removeScriptToEvaluateOnNewDocument({ identifier: preload });
                await setupHubWorld({ client, Page, Emulation, width: 390, height: 844, mobile: true, inbox: 'native', needs: true, hubPages: true });
            }
            const cloud = mode !== 'local', allowed = mode !== 'hub-closed';
            const fixture = (await Page.addScriptToEvaluateOnNewDocument({ source: `(() => {
                const real = window.fetch; window.__savedWrites = []; window.__savedFixture = [1,2].map(id => ({id,kind:'board',ref:'alpha',key:String(id),team:'alpha',title:'Saved Bot',snippet:'Reopen sample '+id,saved_at:'2026-12-01T10:00:00Z',done_at:'2026-12-02T10:00:00Z',server:${JSON.stringify(cloud ? 'm1' : 'local')}}));
                window.fetch = (u,o={}) => { const url=new URL(String(u),location.href), path=url.pathname.replace(/^\\/api\\/remote\\/[^/]+/,''); const method=(o.method||'GET').toUpperCase();
                    if(url.pathname==='/api/account')return Promise.resolve(Response.json({tasks_native:true,saved_native:true,saved_expand:true,saved_routes:{save:true,remove:${mode !== 'hub-done-only'},done:${allowed}}}));
                    if(/^\\/api\\/saved\\/[12]\\/message$/.test(path)&&method==='GET')return Promise.resolve(Response.json({text:'Reopen sample '+path.split('/')[3],partial:false,reason:''}));
                    if(path==='/api/saved'&&method==='GET')return Promise.resolve(Response.json({items:window.__savedFixture,open:window.__savedFixture.filter(i=>!i.done_at).length,done:window.__savedFixture.filter(i=>i.done_at).length}));
                    if(/^\\/api\\/saved\\/[12]$/.test(path)&&method==='PATCH'){const body=JSON.parse(o.body);window.__savedWrites.push({url:url.pathname,method,body});const item=window.__savedFixture.find(i=>i.id===Number(path.split('/').pop()));item.done_at=body.done?'2026-12-03T10:00:00Z':null;return Promise.resolve(Response.json({ok:true}));}
                    return real(u,o); };
            })()` })).identifier;
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired();
            if (!cloud) await install();
            await coralReady(ev, 'startup', 'settings');
            if (cloud) await ev(`import(${S}+'state.js').then(({state})=>{state.servers=[{id:'m1',label:'Owner one',owner:true,status:'online',coral_version:'2.1.46',effective_mode:'interact'}];return true})`);
            await ev(`window.switchNavTab('hub-inbox');import(${S}+'inbox_sidebar.js').then(m=>m.openInboxGroup('saved'))`);
            await waitFor(`import(${S}+'saved.js').then(m=>m.savedView().totals.done===2)`, mode+' messages loaded');
            await ev(`import(${S}+'saved.js').then(m=>m.setSavedTab('done'))`);
            await waitFor(`document.querySelectorAll('.saved-ledger .sl-row').length===2`, mode+' done rows');
            await waitFor(`import(${S}+'inbox_reviews.js').then(m=>[...m.reviewPages(),...m.savedReviewPages()].every(p=>p.ownerOnly||p.error||(p.loaded&&!p.loading)))`, mode+' review reads settle');
            await ev(`[...document.querySelectorAll('.sl-row')].find(r=>r.textContent.includes('Reopen sample 1')).querySelector('.ir-more').click();true`);
            await waitFor(`!![...document.querySelectorAll('[role=menuitem]')].find(b=>b.getClientRects().length)`, mode+' row menu');
            const rowButton = `[...document.querySelectorAll('[role=menuitem]')].find(b=>b.getClientRects().length&&b.textContent.trim()==='Reopen')`;
            const row = await ev(`(b=>b?{w:b.getBoundingClientRect().width,h:b.getBoundingClientRect().height}:null)(${rowButton})`);
            if (!!row !== allowed) failures.push(mode+': wrong row Reopen availability');
            if (row) {
                if (row.w<44||row.h<44) failures.push(mode+': row Reopen under 44px');
                await ev(`(${rowButton}).click();true`);
                await waitFor(`window.__savedWrites.length===1`, mode+' row write');
            } else await ev(`document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}));true`);
            await ev(`[...document.querySelectorAll('.sl-row')].find(r=>r.textContent.includes('Reopen sample 2')).querySelector('.ir-name').click();true`);
            await waitFor(`!!document.querySelector('#inbox-page .wf-more>button')`, mode+' opened saved item');
            await ev(`document.querySelector('#inbox-page .wf-more>button').click();true`);
            await waitFor(`!!document.querySelector('#inbox-page [role=menu]:not([hidden])')`, mode+' item More');
            await shot(mode+'-item-more');
            const itemButton = `[...document.querySelectorAll('#inbox-page [role=menuitem]')].find(b=>b.textContent.trim()==='Reopen')`;
            const item = await ev(`(b=>b?{w:b.getBoundingClientRect().width,h:b.getBoundingClientRect().height}:null)(${itemButton})`);
            if (!!item !== allowed) failures.push(mode+': wrong item Reopen availability');
            if (item) {
                if(item.w<44||item.h<44)failures.push(mode+': item Reopen under 44px');
                await ev(`document.activeElement.dispatchEvent(new KeyboardEvent('keydown',{key:'End',bubbles:true}));true`);
                assert.equal(await ev(`document.activeElement.textContent.trim()`),'Reopen',mode+' End reaches Reopen');
                await ev(`document.activeElement.dispatchEvent(new KeyboardEvent('keydown',{key:'Home',bubbles:true}));true`);
                assert.equal(await ev(`document.activeElement.textContent.trim()`),mode==='hub-done-only'?'Reopen':'Remove from saved',mode+' Home reaches first allowed action');
                await ev(`document.activeElement.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}));true`);
                assert.equal(await ev(`document.activeElement===document.querySelector('#inbox-page .wf-more>button')`),true,mode+' Escape restores More');
                await ev(`document.activeElement.click();true`);
                await ev(`(${itemButton}).click();true`);
                await waitFor(`window.__savedWrites.length===2`, mode+' item write');
            }
            const writes = await ev(`window.__savedWrites`);
            for (const [i,w] of writes.entries()) assert.deepEqual(w,{url:(cloud?'/api/remote/m1':'')+'/api/saved/'+(i+1),method:'PATCH',body:{done:false}},mode+' uses the desktop route and source');
            if(!allowed)assert.equal(writes.length,0,'closed Hub done route sends nothing');
            await Page.removeScriptToEvaluateOnNewDocument({identifier:fixture});
        }
        assert.deepEqual(failures,[],failures.join('\n'));
        console.log('PASS phone Saved row/item Reopen, 44px targets, local/Hub source routing and closed-route gating');
    } finally { await client.close(); }
})().catch(e=>{console.error(e);process.exitCode=1});
