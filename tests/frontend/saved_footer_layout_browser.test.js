// #26609: approved Saved footer at 1280/390, both themes, local/Hub, keyboard actions and exact source routing.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const { setupHubWorld, BASE } = require('./helpers/hub_world');
const { coralReady } = require('./helpers/wait');
const { setTheme } = require('./helpers/contrast');
(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const Input = client.Input;
    const failures = [], shot = require('./helpers/scene_shots')(Page, 'saved-footer');
    const S = `(window.__coralStatic || '/static/')`;
    let preload;
    try {
        await Page.enable();
        if (process.env.CORAL_SAVED_APPROVED_MOCK) {
            const html = require('node:fs').readFileSync(process.env.CORAL_SAVED_APPROVED_MOCK, 'utf8');
            for (const width of [1280,390]) {
                await Emulation.setDeviceMetricsOverride({width,height:1100,deviceScaleFactor:1,mobile:width===390});
                await Page.navigate({url:'data:text/html;base64,'+Buffer.from(html).toString('base64')}); await Page.loadEventFired();
                await shot('approved-'+width);
            }
        }
        for (const mode of ['local', 'hub', 'hub-closed', 'hub-done-only']) {
            if (mode === 'local') {
                preload = (await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD })).identifier;
                await Emulation.setDeviceMetricsOverride({ width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
                await Emulation.setTouchEmulationEnabled({ enabled: true });
            } else if (mode === 'hub') {
                await Page.removeScriptToEvaluateOnNewDocument({ identifier: preload });
                await setupHubWorld({ client, Page, Emulation, width: 390, height: 844, mobile: true, inbox: 'native', needs: true, hubFeed: true, hubPages: true });
            }
            for (const [width,theme] of [[1280,'light'],[1280,'dark'],[390,'light'],[390,'dark']]) {
            await Emulation.setDeviceMetricsOverride({width,height:844,deviceScaleFactor:1,mobile:width===390});
            await Emulation.setTouchEmulationEnabled({enabled:width===390});
            const at=mode+'-'+width+'-'+theme;
            const key=async (key,code,vk)=>{for(const type of ['keyDown','keyUp'])await Input.dispatchKeyEvent({type,key,code,windowsVirtualKeyCode:vk,nativeVirtualKeyCode:vk,...(type==='keyDown'&&key==='Enter'?{text:'\r'}:{})});};
            const cloud = mode !== 'local', allowed = mode !== 'hub-closed';
            const fixture = (await Page.addScriptToEvaluateOnNewDocument({ source: `(() => {
                if (window.__computers) { window.__computers.length = 1; Object.assign(window.__computers[0], {owner:true, coral_version:'2.0.62'}); } const real = window.fetch; window.__savedWrites = []; window.__savedReads=[]; window.__savedFixture = [1,2].map(id => ({id,kind:'board',ref:'alpha',key:String(id),team:'alpha',title:'Saved Bot',snippet:'Reopen sample '+id,saved_at:'2026-12-01T10:00:00Z',done_at:'2026-12-02T10:00:00Z',server:${JSON.stringify(cloud ? 'm1' : 'local')}}));
                window.fetch = (u,o={}) => { const url=new URL(String(u),location.href), path=url.pathname.replace(/^\\/api\\/remote\\/[^/]+/,''); const method=(o.method||'GET').toUpperCase();
                    if(url.pathname==='/api/account')return Promise.resolve(Response.json({tasks_native:true,saved_native:true,saved_expand:true,saved_routes:{save:true,remove:${mode !== 'hub-done-only'},done:${allowed}}}));
                    if(/^\\/api\\/saved\\/[12]\\/message$/.test(path)&&method==='GET')return Promise.resolve(Response.json({text:'Reopen sample '+path.split('/')[3],partial:false,reason:''}));
                    if(path==='/api/board/alpha/messages/all'&&method==='GET'){window.__savedReads.push(url.pathname);return Promise.resolve(Response.json({messages:[{id:2,body:'Reopen sample 2'}]}));}
                    if(path==='/api/saved'&&method==='GET')return Promise.resolve(Response.json({items:window.__savedFixture,open:window.__savedFixture.filter(i=>!i.done_at).length,done:window.__savedFixture.filter(i=>i.done_at).length}));
                    if(/^\\/api\\/saved\\/[12]$/.test(path)&&method==='PATCH'){const body=JSON.parse(o.body);window.__savedWrites.push({url:url.pathname,method,body});const item=window.__savedFixture.find(i=>i.id===Number(path.split('/').pop()));item.done_at=body.done?'2026-12-03T10:00:00Z':null;return Promise.resolve(Response.json({ok:true}));}
                    return real(u,o); };
            })()` })).identifier;
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired();
            if (!cloud) await install();
            await coralReady(ev, 'startup', 'settings');
            await setTheme(ev,theme);
            if (cloud) await ev(`import(${S}+'state.js').then(({state})=>{state.servers=[{id:'m1',label:'Owner one',owner:true,status:'online',coral_version:'2.1.46',effective_mode:'interact'}];return true})`);
            await ev(`window.switchNavTab('hub-inbox');import(${S}+'inbox_sidebar.js').then(m=>m.openInboxGroup('saved'))`);
            await waitFor(`import(${S}+'saved.js').then(m=>m.savedView().totals.done===2)`, mode+' messages loaded');
            await ev(`import(${S}+'saved.js').then(m=>m.setSavedTab('done'))`);
            await waitFor(`document.querySelectorAll('.saved-ledger .sl-row').length===2`, mode+' done rows');
            await waitFor(`import(${S}+'inbox_reviews.js').then(m=>[...m.reviewPages(),...m.savedReviewPages()].every(p=>p.ownerOnly||p.error||(p.loaded&&!p.loading)))`, mode+' review reads settle');
            await ev(`[...document.querySelectorAll('.sl-row')].find(r=>r.textContent.includes('Reopen sample 2')).querySelector('.ir-name').click();true`);
            await waitFor(`!!document.querySelector('#inbox-page .inbox-saved-actions')`,at+' footer');
            const footer=await ev(`(()=>{const bar=document.querySelector('#inbox-page .inbox-saved-actions');return [...bar.querySelectorAll('button')].filter(b=>b.getClientRects().length).map(b=>{const r=b.getBoundingClientRect();return {text:b.textContent.trim(),name:b.getAttribute('aria-label')||'',more:b.getAttribute('aria-haspopup')==='menu',primary:b.classList.contains('btn-primary'),x:r.x,y:r.y,w:r.width,h:r.height}})})()`);
            const reopen=footer.find(b=>b.text==='Reopen'),more=footer.find(b=>b.more),open=footer.find(b=>b.text==='Open board');
            if(!!reopen!==allowed)failures.push(at+': direct Reopen availability');
            if(!!more!==(mode!=='hub-done-only'))failures.push(at+': More follows Remove route');
            if(!open||!open.primary)failures.push(at+': Open board is directly available and primary');
            if(footer.some(b=>b.w<44||b.h<44))failures.push(at+': footer target under 44px');
            if(footer.some(b=>b.text==='Remove from saved'))failures.push(at+': Remove escaped the More menu');
            if(footer.length&&Math.max(...footer.map(b=>b.y))-Math.min(...footer.map(b=>b.y))>2)failures.push(at+': footer is not one row');
            if(reopen&&more&&open&&!(reopen.x<more.x&&more.x<open.x))failures.push(at+': footer order differs from approved layout');
            if(reopen&&Math.abs(reopen.x-await ev(`document.querySelector('#inbox-page .inbox-saved-actions').getBoundingClientRect().left`))>2)failures.push(at+': Reopen must align to the left edge');
            await shot(at+'-footer');
            const moreSelector=`document.querySelector('#inbox-page .inbox-saved-actions [aria-haspopup=menu]')`;
            if(more){
                await ev(`(${moreSelector}).focus();true`);await key('Enter','Enter',13);
                await waitFor(`!![...document.querySelectorAll('#inbox-saved-more [role=menuitem]')].find(b=>b.getClientRects().length)`,at+' keyboard More');
                const labels=await ev(`[...document.querySelectorAll('#inbox-saved-more [role=menuitem]')].filter(b=>b.getClientRects().length).map(b=>b.textContent.trim())`);
                if(await ev(`[...document.querySelectorAll('#inbox-saved-more [role=menuitem]')].filter(b=>b.getClientRects().length).some(b=>b.getBoundingClientRect().height<44)`))failures.push(at+': menu target under 44px');
                if(JSON.stringify(labels)!==JSON.stringify(['Remove from saved']))failures.push(at+': More must contain only Remove from saved');
                await shot(at+'-more');await key('Escape','Escape',27);
                await waitFor(`document.activeElement===${moreSelector}`,at+' Escape restores More');
            }
            if(reopen){
                await ev(`[...document.querySelectorAll('#inbox-page .inbox-saved-actions>button')].find(b=>b.textContent.trim()==='Reopen').focus();true`);
                await key('Enter','Enter',13);
                await waitFor(`window.__savedWrites.length===1`,at+' keyboard Reopen write');
            }
            const writes = await ev(`window.__savedWrites`);
            for (const w of writes) assert.deepEqual(w,{url:(cloud?'/api/remote/m1':'')+'/api/saved/2',method:'PATCH',body:{done:false}},mode+' uses the desktop route and source');
            if(!allowed)assert.equal(writes.length,0,'closed Hub done route sends nothing');
            if(open){
                const target = reopen ? 1 : 2;
                if(reopen){
                    await waitFor(`document.querySelector('#inbox-page').hidden`,at+' Reopen returns to Saved');
                    await ev(`[...document.querySelectorAll('.sl-row')].find(r=>r.textContent.includes('Reopen sample 1')).querySelector('.ir-name').click();true`);
                    await waitFor(`!!document.querySelector('#inbox-page .inbox-saved-actions')`,at+' source item reopened');
                }
                await ev(`window.__savedJump=null;window.selectBoardProject=(project,id)=>{window.__savedJump={project,id}};[...document.querySelectorAll('#inbox-page .inbox-saved-actions>button')].find(b=>b.textContent.trim()==='Open board').focus();true`);
                await key('Enter','Enter',13);
                await waitFor(`!!window.__savedJump`,at+' keyboard Open board');
                assert.deepEqual(await ev(`window.__savedJump`),{project:await ev(`import(${S}+'server_base.js').then(m=>m.identityKey(${JSON.stringify(cloud?'m1':'local')},'alpha'))`),id:target},at+' source-qualified board jump');
            }

            await Page.removeScriptToEvaluateOnNewDocument({identifier:fixture});
            }
        }
        assert.deepEqual(failures,[],failures.join('\n'));
        console.log('PASS approved Saved footer, both widths/themes, keyboard actions and local/Hub gates');
    } finally { await client.close(); }
})().catch(e=>{console.error(e);process.exitCode=1});
