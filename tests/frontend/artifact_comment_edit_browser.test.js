// #27666. An isolated server, a stand-in uploader and real busy/stop events.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const { launchStandIn } = require('./helpers/stand_in_agent');
const { guardSettings } = require('./helpers/settings_guard');
const { removeBoards } = require('./helpers/board_cleanup');
const { coralReady, framesJs } = require('./helpers/wait');
const BASE = require('./test_base').BASE;
const hexOf = data => String(data.digest || data.hex || data.id || '').replace(/^sha256:/,'');
(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const guard=await guardSettings();
    const B = 'cmtedit-' + Date.now().toString(36); let author;
    const httpJson = async (method, p, body, headers = {}) => { const r = await fetch(BASE+p,{method,headers:{'Content-Type':'application/json',...headers},body:body===undefined?undefined:JSON.stringify(body)});return {status:r.status,data:await r.json().catch(()=>({}))}; };
    const upload = async (name, text) => { const r=await fetch(BASE+`/api/agent/artifacts?session_id=${author.sid}&tag=for+review&question=Approve+this%3F`,{method:'POST',headers:{'X-Coral-Session-Token':author.token,'Content-Type':'application/octet-stream','X-Artifact-Name':name,'X-Artifact-Media-Type':'text/markdown'},body:Buffer.from(text)});const data=await r.json();assert.equal(r.status,201,JSON.stringify(data));return hexOf(data); };
    const open = async (hex,name) => { await ev(`import((window.__coralStatic||'/static/')+'artifact_viewer.js').then(v=>v.openArtifactViewer('${hex}',{board:'${B}',server:'local',filename:${JSON.stringify(name)},mediaType:'text/markdown'}))`);await waitFor(`!!document.querySelector('#artifact-viewer .artifact-viewer-markdown')`,'the real Markdown document',10000); };
    try {
        assert.ok(process.env.CORAL_TEST_DATA_DIR,'isolated runner only');
        await Page.enable();await Page.addScriptToEvaluateOnNewDocument({source:PRELOAD});
        await Emulation.setDeviceMetricsOverride({width:1280,height:900,deviceScaleFactor:1,mobile:false});
        await Page.navigate({url:BASE+'/'});await Page.loadEventFired();await install();await coralReady(ev,'startup','liveList','liveListLoaded','settings');
        await httpJson('POST',`/api/board/${B}/subscribe`,{subscriber_id:'Markdown Writer',job_title:'Writer'});
        author=await launchStandIn((method,p,body)=>httpJson(method,p,p==='/api/sessions/launch'?{...body,board_id:B}:body),{displayName:'Markdown Writer'});assert.ok(author.sid && author.token,'real stand-in agent token');
        const liveReply=await (await fetch(BASE+'/api/sessions/live')).json();const live=(Array.isArray(liveReply)?liveReply:liveReply.sessions||[]).find(s=>s.session_id===author.sid);assert.ok(live);
        assert.ok((await httpJson('POST',`/api/board/${B}/subscribe`,{subscriber_id:'Markdown Writer',job_title:'Writer',session_name:`${live.agent_type}-${author.sid}`})).status<300);
        const auth = {'X-Coral-Session-Token': author.token};
        const turn = async event_type => {
            const r = await httpJson('POST', '/api/sessions/live/'+encodeURIComponent(live.name)+'/events',
                {event_type, summary:event_type, session_id:author.sid}, auth);
            assert.ok(r.status < 300, JSON.stringify(r));
        };
        const viewer = '#artifact-viewer:not([hidden])';
        const click = selector => ev(`document.querySelector(${JSON.stringify(viewer + ' ' + selector)}).click(); true`);
        const edit = async text => {
            await click('.ac-entry [aria-label^="Edit comment"]');
            await ev(framesJs(2));
            assert.equal(await ev(`document.activeElement.matches('.ac-entry textarea') && document.activeElement.value`), text);
            await ev('document.activeElement.select(); true');
        };
        for (const width of [1280,390]) {
            await Emulation.setDeviceMetricsOverride({width,height:900,deviceScaleFactor:1,mobile:width===390});
            await Emulation.setTouchEmulationEnabled({enabled:width===390});
            const name = 'comments-' + width + '.md';
            const hex = await upload(name, '# Review '+B+' '+width);
            await open(hex,name);
            // The composer exists during layout, before visibility and focus have settled.
            await waitFor(`!!document.querySelector('${viewer}[data-document-review]:not([data-content-pending="1"]) .ac-save-send')`,width+' review composer',10000);
            const panel = `document.querySelector('${viewer} .ac-panel')`;
            if (await ev(`${panel}.inert || !${panel}.offsetWidth`)) await click('.ac-toggle');
            await waitFor(`!${panel}.inert && ${panel}.querySelector('.ac-input')?.getClientRects().length`, width+' visible comment box');
            await turn('prompt_submit');
            // Use the displayed review form and check that the composer accepted the input before clicking Send.
            await ev(`(() => {
                const input = ${panel}.querySelector('.ac-input');
                input.focus(); input.value = 'Original wording'; input.dispatchEvent(new Event('input', { bubbles:true }));
                return true;
            })()`);
            await waitFor(`${panel}.querySelector('.ac-input')?.value === 'Original wording' && !!${panel}.querySelector('.ac-save-send:enabled')`,width+' ready to send',5000,`${panel}.innerText`);
            await click('.ac-save-send');
            await waitFor(`${panel}.querySelector('.ac-ask-status')?.textContent.includes('Queued')`,width+' busy agent queued',10000,`${panel}.innerText`);
            assert.equal(await ev(`${panel}.querySelector('.ac-body').innerText`),'Original wording');
            // The Request changes form hides the new-comment controls only.
            await waitFor(`!!document.querySelector('${viewer} .artifact-review-changes:not([hidden]):enabled')`,width+' Request changes action');
            await click('.artifact-review-changes');
            await waitFor("document.querySelector('#artifact-viewer').hasAttribute('data-review-form-open')", 'Request changes form open', 3000);
            await edit('Original wording');
            await client.Input.insertText({text:'Discard this'});
            await client.Input.dispatchKeyEvent({type:'keyDown',key:'Escape',code:'Escape',windowsVirtualKeyCode:27});
            await client.Input.dispatchKeyEvent({type:'keyUp',key:'Escape',code:'Escape',windowsVirtualKeyCode:27});
            await waitFor(`${panel}.querySelector('.ac-body')?.innerText==='Original wording'`,'Escape restores text',3000);
            assert.ok(await ev("document.activeElement.matches('.ac-entry [aria-label^=Edit]')"), 'focus returns to Edit');
            await edit('Original wording');
            await client.Input.insertText({text:'Corrected wording'});
            await click('.ac-entry .ac-send');
            await waitFor(`${panel}.querySelector('.ac-body')?.innerText==='Corrected wording'`,'saved inline',6000);
            await turn('stop');
            await waitFor(`fetch('/api/artifacts/${hex}/comments?state=all').then(r=>r.json()).then(d=>d.comments[0].asks.some(a=>!a.queued))`,'hold released',15000);
            const delivery = await httpJson('GET','/api/board/'+B+'/messages?subscriber_id=Markdown%20Writer',undefined,auth);
            const messages = delivery.data.filter(m=>m.content?.includes(hex));
            assert.equal(messages.length,1,JSON.stringify(messages));
            assert.match(messages[0].content,/Corrected wording/);
            assert.doesNotMatch(messages[0].content,/Original wording|Discard this/);
            await click('.artifact-review-cancel');
            await click('.artifact-viewer-close');
            console.log('PASS queued comment edit and delivery',width);
        }
    } finally { if(author)await author.stop().catch(()=>{});await removeBoards(ev,[B]);await guard.restore();await client.close(); }
})().catch(error=>{console.error(error);process.exit(1);});
