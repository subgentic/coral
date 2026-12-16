// Real artifact bytes + real person-only version route on the isolated server. No save stubs.
// Native typing saves one sentence, keeps BOM/CRLF/marks, and the existing version diff
// shows one changed line. A newer agent upload produces 409; only an explicit choice retries.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { connect } = require('./agent_view_harness');
const { launchStandIn } = require('./helpers/stand_in_agent');
const { removeBoards } = require('./helpers/board_cleanup');
const { coralReady, waitStable } = require('./helpers/wait');
const BASE = require('./test_base').BASE;
const hexOf = data => String(data.digest || data.hex || data.id || '').replace(/^sha256:/,'');
(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    // Each run's bytes carry its team's name: a second run on the same server (stress, a rerun) would otherwise upload bytes another team already holds, and the versions route answers 409 ambiguous_series (#23929).
    const B = 'mdmodes-' + Date.now().toString(36); let author;
    const httpJson = async (method, p, body, headers = {}) => { const r = await fetch(BASE+p,{method,headers:{'Content-Type':'application/json',...headers},body:body===undefined?undefined:JSON.stringify(body)});return {status:r.status,data:await r.json().catch(()=>({}))}; };
    const person = (method,p,body) => ev(`fetch(${JSON.stringify(p)},{method:${JSON.stringify(method)},headers:{'Content-Type':'application/json'},body:${body===undefined?'undefined':JSON.stringify(JSON.stringify(body))}}).then(async r=>({status:r.status,data:await r.json().catch(()=>({}))}))`);
    const upload = async (name, text, previous) => { const r=await fetch(BASE+`/api/agent/artifacts?session_id=${author.sid}`,{method:'POST',headers:{'X-Coral-Session-Token':author.token,'Content-Type':'application/octet-stream','X-Artifact-Name':name,'X-Artifact-Media-Type':'text/markdown',...(previous?{'X-Artifact-New-Version-Of':previous}:{})},body:Buffer.from(text)});const data=await r.json();assert.equal(r.status,201,JSON.stringify(data));return hexOf(data); };
    const bytes = hex => ev(`fetch('/api/artifacts/${hex}?v=2').then(r=>r.arrayBuffer()).then(b=>Array.from(new Uint8Array(b)))`);
    const nativeClick = async selector => {
        // Scroll only an off-target control, then wait on its enabled, stable geometry.
        await ev(`(()=>{const e=document.querySelector(${JSON.stringify(selector)});if(!e)throw Error('Missing '+${JSON.stringify(selector)});const r=e.getBoundingClientRect();if(!e.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2)))e.scrollIntoView({block:'nearest',inline:'nearest'});})()`);
        await waitStable(ev, `(()=>{const e=document.querySelector(${JSON.stringify(selector)}),r=e.getBoundingClientRect();return{x:r.x,y:r.y,w:r.width,h:r.height,disabled:!!e.disabled};})()`, selector+' enabled stable rectangle', 40, {timeout:5000,accept:r=>!r.disabled&&r.w>0&&r.h>0});
        const r=await ev(`(()=>{const e=document.querySelector(${JSON.stringify(selector)}),b=e.getBoundingClientRect(),x=b.x+b.width/2,y=b.y+b.height/2;if(!e.contains(document.elementFromPoint(x,y)))throw Error('Covered '+${JSON.stringify(selector)}+' by '+document.elementFromPoint(x,y)?.outerHTML);return{x,y};})()`);
        await client.Input.dispatchMouseEvent({type:'mousePressed',...r,button:'left',clickCount:1});await client.Input.dispatchMouseEvent({type:'mouseReleased',...r,button:'left',clickCount:1}); };
    const edit = async () => { if(await ev(`document.querySelector('.artifact-viewer-edit').getClientRects().length > 0`)) await nativeClick('.artifact-viewer-edit'); else { await nativeClick('.artifact-viewer-more'); await waitFor(`!document.querySelector('.artifact-viewer-menu').hidden`,'phone More actions',5000); await nativeClick('.artifact-viewer-edit-item'); } };
    // Edit opens Live (#25475); these flows type in Raw text: select the words in the source and type over them with a real key insert
    const type = async (oldText,newText) => { if(!(await ev(`!!document.querySelector('.amd-raw')`))) { await nativeClick('.amd-mode-raw'); await waitFor(`!!document.querySelector('.amd-raw')`,'Raw text',5000); } await ev(`(()=>{const t=document.querySelector('.amd-raw'),o=${JSON.stringify(oldText)},i=t.value.indexOf(o);if(i<0)throw Error('No such words in the source: '+o);t.focus();t.setSelectionRange(i,i+o.length);return true;})()`);await client.Input.insertText({text:newText}); };
    const shot = async name => { if(name.startsWith('raw-'))await waitStable(ev,`[...document.querySelectorAll('.amd-modes .btn')].map(e=>({color:getComputedStyle(e).color,background:getComputedStyle(e).backgroundColor}))`,'mode button colors settled',40,{timeout:5000});const dir=process.env.CORAL_SCREENSHOT_DIR;if(!dir)return;fs.mkdirSync(dir,{recursive:true});fs.writeFileSync(path.join(dir,name+'.png'),Buffer.from((await Page.captureScreenshot({format:'png'})).data,'base64')); };
    const open = async (hex,name,version=0) => { await ev(`import((window.__coralStatic||'/static/')+'artifact_viewer.js').then(v=>v.openArtifactViewer('${hex}',{board:'${B}',server:'local',filename:${JSON.stringify(name)},mediaType:'text/markdown'}))`);await waitFor(`!!document.querySelector('#artifact-viewer .artifact-viewer-markdown')`,'the real Markdown document',10000);
        if(version) {
            await waitFor(`document.querySelector('.av-current')?.getAttribute('aria-label')?.startsWith('Version: v${version} of ')`,'version header ready before Edit',8000);
        }
    };
    try {
        assert.ok(process.env.CORAL_TEST_DATA_DIR,'isolated runner only');
        await Page.enable();await Page.addScriptToEvaluateOnNewDocument({source:PRELOAD});
        await Emulation.setDeviceMetricsOverride({width:1280,height:900,deviceScaleFactor:1,mobile:false});
        await Page.navigate({url:BASE+'/'});await Page.loadEventFired();await install();await coralReady(ev,'startup','liveList','liveListLoaded','settings');
        author=await launchStandIn(httpJson,{displayName:'Markdown Writer'});assert.ok(author.sid && author.token,'real stand-in agent token');
        const liveReply=await (await fetch(BASE+'/api/sessions/live')).json();const live=(Array.isArray(liveReply)?liveReply:liveReply.sessions||[]).find(s=>s.session_id===author.sid);assert.ok(live);
        assert.ok((await httpJson('POST',`/api/board/${B}/subscribe`,{subscriber_id:'Markdown Writer',job_title:'Writer',session_name:`${live.agent_type}-${author.sid}`})).status<300);

        for(const [w,theme,font] of [[1280,'dark',16],[390,'light',32]]) {
            await Emulation.setDeviceMetricsOverride({width:w,height:900,deviceScaleFactor:1,mobile:w===390});
            await ev(`document.documentElement.dataset.theme='${theme}';document.documentElement.style.fontSize='${font}px';true`);
            const name=`nested-list-${w}.md`,source=`\ufeff# Lists ${w} ${B}\r\n\r\n- Parent words\r\n  - Nested words\r\n    Continued words\r\n- Last words\r\n\r\nUnchanged tail.\r\n`;
            const original=await upload(name,source);await open(original,name);await waitFor(`!document.querySelector('.artifact-viewer-edit').hidden`,'owner edit ready',10000);await shot(`lists-before-${w}`);
            // #25475 (the Operator): an Edit button in the top row, immediately left of Share; on a phone it folds into the ⋯ menu the way Full screen does
            // Share shows only when this computer offers a way to share (Show in Finder is macOS only, Dropbox, Google Doc): on Linux it is hidden and the row reads Edit, the comment icon, ⋯ (tasks #25625, #26945: the comment icon sits right of Share)
            const editPlace=noShare=>ev(`(()=>{const e=document.querySelector('.artifact-viewer-edit'),w=document.querySelector('.artifact-viewer-sharewrap'),was=w.hidden;if(${noShare})w.hidden=true;const s=w.getClientRects().length?w:document.querySelector('.artifact-viewer-morewrap'),a=e.getBoundingClientRect(),b=s.getBoundingClientRect(),mid=r=>(r.top+r.bottom)/2;
                const between=[...document.querySelectorAll('.artifact-viewer-header button,.artifact-viewer-header a')].filter(x=>x!==e&&!s.contains(x)&&x.getClientRects().length).filter(x=>{const r=x.getBoundingClientRect();return Math.abs(mid(r)-mid(b))<4&&r.left>=a.right-1&&r.right<=b.left+1;}).sort((x,y)=>x.getBoundingClientRect().left-y.getBoundingClientRect().left);
                const chain=[e,...between,s].map(x=>x.getBoundingClientRect()),tight=chain.slice(1).every((r,i)=>r.left>=chain[i].right&&r.left-chain[i].right<=12);
                w.hidden=was;return{text:e.getAttribute('aria-label')||e.textContent,next:s===w?'Share':'More actions',shown:a.width>0,sameRow:Math.abs(mid(a)-mid(b))<4,tight,between:between.map(x=>x.classList.contains('ac-toggle')?'comment toggle':x.className)};})()`);
            if(w===1280) {
                const where=await editPlace(false),shared=await ev(`document.querySelector('.artifact-viewer-sharewrap').getClientRects().length>0`);
                const noShareRow=await ev(`document.querySelector('.ac-toggle')?.getClientRects().length>0`)?['comment toggle']:[];
                assert.deepEqual(where,{text:'Edit',next:shared?'Share':'More actions',shown:true,sameRow:true,tight:true,between:shared?[]:noShareRow},'Edit sits in the top row right before Share; where this computer offers no Share the comment toggle, when shown, is between Edit and ⋯');
                assert.deepEqual(await editPlace(true),{text:'Edit',next:'More actions',shown:true,sameRow:true,tight:true,between:noShareRow},'with no Share offered (Linux), the top row reads Edit, comment toggle, ⋯');
            }
            else assert.deepEqual(await ev(`(()=>{const root=document.documentElement,font=root.style.fontSize;root.style.fontSize='16px';const e=document.querySelector('.artifact-viewer-edit'),i=document.querySelector('.artifact-viewer-edit-item'),t=document.querySelector('.artifact-viewer-title').getBoundingClientRect(),c=document.querySelector('.artifact-viewer-close').getBoundingClientRect(),mid=r=>(r.top+r.bottom)/2;return{button:e.getClientRects().length>0,item:!i.hidden&&i.textContent,closeInNameRow:Math.abs(mid(t)-mid(c))<12,font:(root.style.fontSize=font)};})()`),{button:false,item:'Edit',closeInNameRow:true,font:'32px'},'a phone: Edit folds into the ⋯ menu like Full screen, and at the default text size the close button stays in the name row');
            await edit();await waitFor(`!!document.querySelector('.amd-pm')`,'the Live editor',8000);await shot(`lists-edit-${w}`);
            // #25475 (the Operator): Edit opens Live, and Live and Raw text are the only modes (Preview belongs to Raw text)
            assert.deepEqual(await ev(`[...document.querySelectorAll('.amd-modes .btn')].filter(b=>!b.hidden).map(b=>[b.textContent,b.getAttribute('aria-pressed')])`),[['Live','true'],['Raw text','false']],'Edit opens Live; Live and Raw text are the only modes');
            assert.equal(await ev(`!!document.querySelector('.amd-mode-rendered,.amd-text,.amd-block')`),false,'no Rendered text mode or its word-run editors');
            await type('Nested words','Revised nested');
            await shot(`lists-draft-${w}`);await nativeClick('.amd-save');await waitFor(`!document.querySelector('.amd-editor') && !!document.querySelector('.artifact-viewer-version')`,'new list version',10000);
            let versions=(await person('GET',`/api/artifacts/${original}/versions`)).data;assert.equal(versions.length,2);let saved=versions.find(v=>v.is_latest)||versions.at(-1),hex=hexOf(saved);
            const expected=source.replace('Nested words','Revised nested');assert.equal(Buffer.from(await bytes(hex)).toString(),expected,'BOM/CRLF, markers and all untouched bytes retained');assert.deepEqual(Buffer.from(await bytes(original)),Buffer.from(source));
            await open(hex,name,2);await waitFor(`!document.querySelector('.artifact-viewer-edit').hidden`,'edit saved list',8000);await edit();await waitFor(`!!document.querySelector('.amd-pm')`,'saved list editor',8000);await type('Parent words','My unsaved parent');
            const theirs=expected.replace('Unchanged tail.','Agent updated tail.');const latestHex=await upload(name,theirs,hex);await nativeClick('.amd-save');await waitFor(`!!document.querySelector('.amd-open-latest')`,'stale save refused',10000);
            assert.equal((await person('GET',`/api/artifacts/${original}/versions`)).data.length,3,'stale draft makes no version');assert.equal(await ev(`!!document.querySelector('.amd-reapply,.amd-save-after')`),false);
            await nativeClick('.amd-open-latest');await waitFor(`!!document.querySelector('.amd-kept:not([hidden])')`,'draft kept for manual redo',8000);assert.equal((await person('GET',`/api/artifacts/${original}/versions`)).data.length,3,'opening latest never saves');assert.deepEqual(Buffer.from(await bytes(latestHex)),Buffer.from(theirs));
            assert.ok(await ev(`[...document.querySelectorAll('.amd-kept-source')].some(t=>t.value.includes('My unsaved parent'))`));assert.equal(await ev(`document.querySelector('.amd-save').disabled`),true);
            await shot(`lists-stale-${w}`);await nativeClick('.amd-cancel');await waitFor(`!!document.querySelector('.amd-discard[open]')`,'old draft guarded',5000);await nativeClick('.amd-discard .btn-danger');await waitFor(`!document.querySelector('.amd-editor')`,'discard explicit',5000);await nativeClick('.artifact-viewer-close');
            console.log(`PASS Edit opens Live, Live and Raw text only, exact saved bytes and no stale auto-save ${w}px ${font}px`);
            const rawName=`raw-${w}.md`,rawSource=`\ufeff# Raw ${w} ${B}\r\n\r\nOld words.\r\n`;
            const rawHex=await upload(rawName,rawSource);await open(rawHex,rawName);await waitFor(`!document.querySelector('.artifact-viewer-edit').hidden`,'raw edit capability',8000);await edit();await waitFor(`!!document.querySelector('.amd-mode-raw')`,'editor mode controls ready',8000);await nativeClick('.amd-mode-raw');await waitFor(`!!document.querySelector('.amd-raw')`,'whole file source',5000);await shot(`raw-before-${w}`);
            const rawPayload='<script>window.RAW_BAD=1</script>\n[bad](javascript:alert(1))\n![remote](https://example.com/blocked.png)\n[local](coral://artifacts/'+rawHex+')\n## New structure\nNew words.';
            await ev(`document.querySelector('.amd-raw').focus();document.querySelector('.amd-raw').select();true`);await client.Input.insertText({text:`# Raw ${w} ${B}\n\n`+rawPayload+'\n'});await nativeClick('.amd-preview-toggle');
            assert.equal(await ev(`!!document.querySelector('.amd-preview script,.amd-preview [href^="javascript:"],.amd-preview img[src^="https:"]')`),false);assert.equal(await ev(`!!document.querySelector('.amd-preview [href^="coral:"]')`),true);assert.equal(await ev(`window.RAW_BAD`),undefined);await ev(`document.querySelector('.amd-preview').scrollIntoView({block:'start'});true`);await shot(`raw-preview-${w}`);
            await nativeClick('.amd-mode-live');await waitFor(`!!document.querySelector('.amd-pm h2')`,'Live shows the new structure',8000);await nativeClick('.amd-mode-raw');assert.equal(await ev(`document.querySelector('.amd-raw').value`),`# Raw ${w} ${B}\n\n`+rawPayload+'\n');await nativeClick('.amd-save');await waitFor(`!document.querySelector('.amd-editor') && !!document.querySelector('.artifact-viewer-version')`,'raw version saved',10000);await waitFor(`document.querySelector('.artifact-viewer-markdown h2')?.textContent==='New structure'`,'saved raw Markdown rendered',8000);
            const rawVersions=(await person('GET',`/api/artifacts/${rawHex}/versions`)).data;assert.equal(rawVersions.length,2);const rawSaved=hexOf(rawVersions.find(v=>v.is_latest)||rawVersions.at(-1));const rawExpected=rawSource.replace('Old words.',rawPayload.replace(/\n/g,'\r\n'));assert.equal(Buffer.from(await bytes(rawSaved)).toString(),rawExpected);assert.equal(await ev(`!!document.querySelector('.artifact-viewer-markdown script,.artifact-viewer-markdown [href^="javascript:"],.artifact-viewer-markdown img[src^="https:"]')`),false);assert.equal(await ev(`!!document.querySelector('.artifact-viewer-markdown [data-artifact="${rawHex}"]')`),true);await shot(`raw-saved-${w}`);await nativeClick('.artifact-viewer-close');
            console.log(`PASS raw mode switches, strict preview/saved rendering and exact bytes ${w}px ${font}px`);




        }
    } finally { if(author)await author.stop().catch(()=>{});await removeBoards(ev,[B]);await client.close(); }
})().catch(error=>{console.error(error);process.exit(1);});
