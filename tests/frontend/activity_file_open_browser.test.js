// #24017: file ids in Activity are not all content digests. Real row pointer clicks,
// the versions route's response shape and the real viewer at desktop and phone widths.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { connect } = require('./agent_view_harness');
const { coralReady } = require('./helpers/wait');
const BASE = require('./test_base').BASE;
const ACTIONS = ['file_review','file_version','file_comment','file_reply','approve','changes','deny','ignore','save','undone','preview_trust','preview_untrust','file_edit','file_edit_send','file_star','file_unstar'];
(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        for (const [width,theme] of [[1280,'light'],[1280,'dark'],[390,'light'],[390,'dark']]) {
            await Emulation.setDeviceMetricsOverride({ width, height:900, deviceScaleFactor:1, mobile:width === 390 });
            await Page.navigate({ url:BASE+'/' }); await Page.loadEventFired(); await install();
            await coralReady(ev,'startup','liveList','settings');
            await ev(`(() => {const r=document.documentElement;for(const p of [...r.style])if(p.startsWith('--'))r.style.removeProperty(p);r.setAttribute('data-theme','${theme}');return true;})()`);
            await ev(`(async () => {
                const actions=${JSON.stringify(ACTIONS)}, json=(b,s=200)=>Promise.resolve(new Response(JSON.stringify(b),{status:s,headers:{'Content-Type':'application/json'}}));
                window.__files=actions.map((action,i)=>({action,id:(i+1).toString(16).padStart(32,'0'),digest:(i+20).toString(16).padStart(64,'0')}));
                window.__rows=window.__files.map((f,i)=>({id:i+1,action:f.action,item_kind:'file',item_id:i%2?f.digest:f.id.toUpperCase(),team:'sample-team',title:f.action+'.txt',note:'Sample activity',at:new Date(Date.now()-i*1000).toISOString(),source:'local'}));
                window.__rows.push({...window.__rows[0],id:100,item_id:'f'.repeat(32),version:'e'.repeat(64),title:'exact-version.txt'});
                window.__rows.push({...window.__rows[0],id:101,item_id:'d'.repeat(32),title:'missing-file.txt'});
                window.__rows.push({...window.__rows[0],id:102,item_id:'unknown-file',title:'unknown-file.txt'});
                window.__rows.push({id:103,action:'setting_change',item_kind:'setting',item_id:'cli_path_claude',team:'',note:'cli_path_claude',at:new Date().toISOString(),source:'local'});
                window.__lookups=[];const original=window.fetch;
                window.fetch=(url,opts={})=>{const p=new URL(String(url),location.href).pathname;
                    if(p==='/api/activity')return json({actions:window.__rows,check:{intact:true,rows:window.__rows.length}});
                    const series=p.match(/^\\/api\\/artifacts\\/series\\/([a-f0-9]{32})\\/versions$/);
                    if(series){if(window.__coldRead){window.__coldRead=false;return new Promise(resolve=>{window.__releaseCold=()=>{window.__releasedCold=true;resolve(window.__coldFail?json({error:'artifact not found'},404):json([{digest:window.__files[0].digest,version:2,file_id:window.__files[0].id}]));};});}window.__lookups.push(series[1]);const f=window.__files.find(f=>f.id===series[1]);return f?json([{digest:'c'.repeat(64),version:1,file_id:f.id},{digest:f.digest,version:2,file_id:f.id}]):json({error:'artifact not found'},404);}
                    const file=p.match(/^\\/api\\/artifacts\\/([a-f0-9]{64})(?:\\/(meta))?$/);
                    if(file){const f=window.__files.find(f=>f.digest===file[1]), name=f?f.action:'exact-version';return file[2]?json({id:file[1],name:name+'.txt',media_type:'text/plain',size:40}):Promise.resolve(new Response('Contents of '+name,{headers:{'Content-Type':'text/plain'}}));}
                    return original(url,opts);};
                localStorage.setItem('coral-inbox-activity-filters',JSON.stringify({important:false}));
                localStorage.setItem('coral-inbox-activity-group','none');
                window.switchNavTab('hub-inbox');await (await import((window.__coralStatic||'/static/')+'inbox_sidebar.js')).openInboxGroup('activity');
            })()`);
            await waitFor(`document.querySelectorAll('#group-table-view .al-row').length === 20`,'all file actions');
            const clickRow=async id=>{
                const point=await ev(`(() => {const r=document.querySelector('#group-table-view .al-row[data-key="${id}"]');r.scrollIntoView({block:'center'});const b=r.getBoundingClientRect(),x=b.left+2,y=b.top+b.height/2,hit=document.elementFromPoint(x,y);if(!r.contains(hit)||hit.closest('button,a'))throw Error('Expected bare row hit');return{x,y};})()`);
                await client.Input.dispatchMouseEvent({type:'mousePressed',...point,button:'left',clickCount:1});
                await client.Input.dispatchMouseEvent({type:'mouseReleased',...point,button:'left',clickCount:1});
            };
            for (let i=0;i<ACTIONS.length+1;i++) {
                const action=ACTIONS[i]||'exact-version', id=i<ACTIONS.length?i+1:100;
                if(i===0){
                    if(process.env.CORAL_SCREENSHOT_DIR){fs.mkdirSync(process.env.CORAL_SCREENSHOT_DIR,{recursive:true});fs.writeFileSync(process.env.CORAL_SCREENSHOT_DIR+'/activity-before-'+width+'-'+theme+'.png',Buffer.from((await Page.captureScreenshot({format:'png'})).data,'base64'));}
                    await ev(`window.__coldRead=true; window.__releasedCold=false; true`);
                }
                if(i===1) await ev(`window.__warmFlashed=false;window.__warmObserver=new MutationObserver(()=>{if(document.querySelector('.al-row[data-key="2"][aria-busy="true"]'))window.__warmFlashed=true;});window.__warmObserver.observe(document.querySelector('.activity-folder'),{attributes:true,subtree:true});true`);
                await clickRow(id);
                if(i===0){
                    await waitFor(`!!window.__releaseCold`,'cold first open waits for its file');
                    await waitFor(`document.querySelector('.al-row[data-key="1"][aria-busy="true"]')?.textContent.includes('Opening…')`,'slow first open shows existing loading chip',1000).catch(()=>{});
                    const busy=await ev(`!!document.querySelector('.al-row[data-key="1"][aria-busy="true"]')`);
                    if(process.env.CORAL_SCREENSHOT_DIR){fs.mkdirSync(process.env.CORAL_SCREENSHOT_DIR,{recursive:true});fs.writeFileSync(process.env.CORAL_SCREENSHOT_DIR+'/activity-opening-'+width+'-'+theme+'.png',Buffer.from((await Page.captureScreenshot({format:'png'})).data,'base64'));}
                    await ev(`window.__releaseCold();true`);
                    assert.equal(busy,true,width+' cold first open gives feedback while its read is pending');
                    await waitFor(`!document.querySelector('.al-row[aria-busy="true"]')`,'loading clears after open');
                }
                if (['approve','changes','deny'].includes(action)) {
                    await waitFor(`!!document.querySelector('.activity-file-dialog[open]')`,action+' decision dialog');
                    await ev(`[...document.querySelectorAll('.activity-file-dialog button')].find(b=>b.textContent.trim().endsWith('Open file')).click();true`);
                }
                await waitFor(`document.querySelector('#artifact-viewer:not([hidden])')?.textContent.includes('Contents of ${action}')`,width+' '+action+' opens its own file',8000).catch(async e=>{console.error(await ev(`JSON.stringify({lookups:window.__lookups,toasts:[...document.querySelectorAll('.toast')].map(e=>e.textContent),viewer:document.querySelector('#artifact-viewer')?.textContent.slice(-1500)})`));throw e;});
                if(i===0&&process.env.CORAL_SCREENSHOT_DIR){fs.mkdirSync(process.env.CORAL_SCREENSHOT_DIR,{recursive:true});fs.writeFileSync(process.env.CORAL_SCREENSHOT_DIR+'/activity-file-'+width+'.png',Buffer.from((await Page.captureScreenshot({format:'png'})).data,'base64'));}
                if(i===1){assert.equal(await ev(`window.__warmFlashed`),false,'warm open does not flash loading');await ev(`window.__warmObserver.disconnect();true`);}
                await ev(`document.querySelector('#artifact-viewer .artifact-viewer-close').click();true`);
                await waitFor(`!document.querySelector('#artifact-viewer:not([hidden])')`,'viewer closes');
            }
            // A newer click clears the old row and the old read cannot open over it.
            await ev(`window.__coldRead=true;true`); await clickRow(1);
            await waitFor(`!!document.querySelector('.al-row[aria-busy="true"]')`,'delayed open is busy');
            await clickRow(2);
            await waitFor(`document.querySelector('#artifact-viewer:not([hidden])')?.textContent.includes('Contents of file_version')`,'newer file opens');
            await ev(`window.__releaseCold();true`);
            await waitFor(`!document.querySelector('.al-row[aria-busy="true"]')`,'superseded loading clears');
            assert.equal(await ev(`document.querySelector('#artifact-viewer:not([hidden])')?.textContent.includes('Contents of file_version')`),true,'old read does not replace newer viewer');
            await ev(`document.querySelector('#artifact-viewer .artifact-viewer-close').click();true`);
            await ev(`window.__coldRead=true;window.__coldFail=true;true`); await clickRow(1);
            await waitFor(`!!document.querySelector('.al-row[aria-busy="true"]')`,'slow failed open shows loading');
            await ev(`window.__releaseCold();true`);
            await waitFor(`[...document.querySelectorAll('.toast.error')].some(t=>t.textContent.includes('This file is no longer available.'))`,'failed open reports error');
            assert.equal(await ev(`!!document.querySelector('.al-row[aria-busy="true"]')`),false,'failed open restores row status');
            assert.equal(await ev(`document.querySelector('.al-row[data-key="1"] .ir-status').textContent.includes('Opening')`),false,'failed open clears loading words');
            await ev(`window.__coldFail=false;document.querySelectorAll('.toast-close').forEach(b=>b.click());true`);
            assert.equal(await ev(`window.__lookups.includes('f'.repeat(32))`),false,'recorded digest takes precedence over stable file id');
            for(const id of [101,102]){await clickRow(id);await waitFor(`[...document.querySelectorAll('#toast-host .toast.error')].some(t=>t.textContent.includes('This file is no longer available.'))`,width+' unknown file reports an error');assert.equal(await ev(`!!document.querySelector('#artifact-viewer:not([hidden])')`),false);await ev(`document.querySelectorAll('#toast-host .toast-close').forEach(t=>t.click());true`);}
            await clickRow(103);
            await waitFor(`document.getElementById('settings-modal')?.getClientRects().length > 0 && document.getElementById('settings-cli-path-claude')?.getClientRects().length > 0 && document.activeElement?.id === 'settings-cli-path-claude'`,width+' settings record opens the changed CLI path',8000).catch(async e=>{console.error(await ev(`JSON.stringify({open:document.getElementById('settings-modal')?.style.display,focused:document.activeElement?.id,row:document.getElementById('settings-cli-path-claude')?.closest('.sv-row')?.outerHTML.slice(0,1500),toasts:[...document.querySelectorAll('.toast')].map(t=>t.textContent)})`));throw e;});
            await ev(`document.getElementById('settings-cancel-btn').click();true`);
            // Closing Settings gives its history entries back with a Back (settings_history.js, overlay_hold.js), which lands a moment later: the next width's navigate made before it was aborted by it
            // (net::ERR_ABORTED, the page left on /inbox/activity and no load event: 3 of 30 under load, task #26103). The next page waits for that Back to land.
            await waitFor(`document.getElementById('settings-modal')?.style.display !== 'flex' && !history.state?.coralOverlay`,width+' Settings closed and its history entries given back');
            console.log('PASS '+width+': all16 file action kinds, exact version, unknown ids and settings through full-row clicks');
        }
    } finally { await client.close(); }
})().catch(e=>{console.error(e);process.exit(1);});
