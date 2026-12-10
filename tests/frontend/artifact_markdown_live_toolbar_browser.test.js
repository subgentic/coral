// The Markdown editor's look (task #25549, the Operator's notes on #25475's screenshots), at 1280 and 390, dark and light:
//   1. Edit in the viewer's top row is an icon button (a pencil), named "Edit" for a screen reader and on hover.
//   2. The Live toolbar is one set of line icons (no letters or words) packed at the left in even groups;
//      undo and redo use the same icon size and colour as the rest.
//   3. The Live view is evenly spaced, and its text is the size and spacing the viewer shows the same document at.
// Real artifact bytes on the isolated server (a stand-in agent uploads them); no stubs.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { connect } = require('./agent_view_harness');
const { launchStandIn } = require('./helpers/stand_in_agent');
const { removeBoards } = require('./helpers/board_cleanup');
const { coralReady, waitStable, framesJs } = require('./helpers/wait');
const BASE = require('./test_base').BASE;
const hexOf = data => String(data.digest || data.hex || data.id || '').replace(/^sha256:/,'');
(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const B = 'mdtools-' + Date.now().toString(36); let author;
    const httpJson = async (method, p, body) => { const r = await fetch(BASE+p,{method,headers:{'Content-Type':'application/json'},body:body===undefined?undefined:JSON.stringify(body)});return {status:r.status,data:await r.json().catch(()=>({}))}; };
    const upload = async (name, text) => { const r=await fetch(BASE+`/api/agent/artifacts?session_id=${author.sid}`,{method:'POST',headers:{'X-Coral-Session-Token':author.token,'Content-Type':'application/octet-stream','X-Artifact-Name':name,'X-Artifact-Media-Type':'text/markdown'},body:Buffer.from(text)});const data=await r.json();assert.equal(r.status,201,JSON.stringify(data));return hexOf(data); };
    const nativeClick = async selector => {
        await ev(`(()=>{const e=document.querySelector(${JSON.stringify(selector)});if(!e)throw Error('Missing '+${JSON.stringify(selector)});const r=e.getBoundingClientRect();if(!e.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2)))e.scrollIntoView({block:'nearest',inline:'nearest'});})()`);
        await waitStable(ev, `(()=>{const e=document.querySelector(${JSON.stringify(selector)}),r=e.getBoundingClientRect();return{x:r.x,y:r.y,w:r.width,h:r.height,disabled:!!e.disabled};})()`, selector+' enabled stable rectangle', 40, {timeout:5000,accept:r=>!r.disabled&&r.w>0&&r.h>0});
        const r=await ev(`(()=>{const e=document.querySelector(${JSON.stringify(selector)}),b=e.getBoundingClientRect(),x=b.x+b.width/2,y=b.y+b.height/2;if(!e.contains(document.elementFromPoint(x,y)))throw Error('Covered '+${JSON.stringify(selector)}+' by '+document.elementFromPoint(x,y)?.outerHTML);return{x,y};})()`);
        await client.Input.dispatchMouseEvent({type:'mousePressed',...r,button:'left',clickCount:1});await client.Input.dispatchMouseEvent({type:'mouseReleased',...r,button:'left',clickCount:1}); };
    const edit = async () => { if(await ev(`document.querySelector('.artifact-viewer-edit').getClientRects().length > 0`)) await nativeClick('.artifact-viewer-edit'); else { await nativeClick('.artifact-viewer-more'); await waitFor(`!document.querySelector('.artifact-viewer-menu').hidden`,'phone More actions',5000); await nativeClick('.artifact-viewer-edit-item'); } };
    const shot = async name => { const dir=process.env.CORAL_SCREENSHOT_DIR;if(!dir)return;await ev(`document.querySelectorAll('.amd-live-tools').forEach(t=>{t.style.pointerEvents='none';});true`);await client.Input.dispatchMouseEvent({type:'mouseMoved',x:2,y:2});await client.Input.dispatchMouseEvent({type:'mouseMoved',x:1,y:1});await ev(`(async()=>{await ${framesJs(2)};document.querySelectorAll('.amd-live-tools').forEach(t=>{t.style.pointerEvents='';});return true;})()`);await waitStable(ev,`[...document.querySelectorAll('.amd-live-tools button')].map(b=>getComputedStyle(b).backgroundColor)`,'toolbar colours settled',40,{timeout:5000}); /* the tap that chose Edit leaves its spot hovered: no fill in a shot */fs.mkdirSync(dir,{recursive:true});fs.writeFileSync(path.join(dir,name+'.png'),Buffer.from((await Page.captureScreenshot({format:'png'})).data,'base64')); };
    const open = async (hex,name) => { await ev(`import((window.__coralStatic||'/static/')+'artifact_viewer.js').then(v=>v.openArtifactViewer('${hex}',{board:'${B}',server:'local',filename:${JSON.stringify(name)},mediaType:'text/markdown'}))`);await waitFor(`!!document.querySelector('#artifact-viewer .artifact-viewer-markdown p')`,'the real Markdown document',10000); };
    // Font sizes of the same blocks: the viewer's rendering and the Live editor's.
    const sizes = root => `(()=>{const r=document.querySelector(${JSON.stringify(root)});const f=s=>{const e=r&&r.querySelector(s);return e?getComputedStyle(e).fontSize:null;};const top=s=>[...r.querySelectorAll(s)].map(e=>e.getBoundingClientRect());const li=top('li'),q=top('blockquote');return{p:f('p'),h1:f('h1'),li:f('li'),liPitch:li.length>1?Math.round(li[1].top-li[0].top):null,quoteH:q.length?Math.round(q[0].height):null};})()`;
    try {
        assert.ok(process.env.CORAL_TEST_DATA_DIR,'isolated runner only');
        await Page.enable();await Page.addScriptToEvaluateOnNewDocument({source:PRELOAD});
        await Emulation.setDeviceMetricsOverride({width:1280,height:900,deviceScaleFactor:1,mobile:false});
        await Page.navigate({url:BASE+'/'});await Page.loadEventFired();await install();await coralReady(ev,'startup','liveList','liveListLoaded','settings');
        author=await launchStandIn(httpJson,{displayName:'Toolbar Writer'});assert.ok(author.sid && author.token,'real stand-in agent token');
        const liveReply=await (await fetch(BASE+'/api/sessions/live')).json();const live=(Array.isArray(liveReply)?liveReply:liveReply.sessions||[]).find(s=>s.session_id===author.sid);assert.ok(live);
        assert.ok((await httpJson('POST',`/api/board/${B}/subscribe`,{subscriber_id:'Toolbar Writer',job_title:'Writer',session_name:`${live.agent_type}-${author.sid}`})).status<300);
        const report = {}, fails = [];
        // MD_TOOLBAR_PROBE=1 records every failed check instead of stopping at the first (for measuring main)
        const A = process.env.MD_TOOLBAR_PROBE ? new Proxy(assert,{get:(t,k)=>(...a)=>{try{t[k](...a);}catch(e){fails.push(e.message.split('\n')[0]);}}}) : assert;
        for(const [w,theme] of [[1280,'dark'],[1280,'light'],[390,'dark'],[390,'light']]) {
            const tag=`${w}-${theme}`;
            await Emulation.setDeviceMetricsOverride({width:w,height:900,deviceScaleFactor:1,mobile:w===390});
            await ev(`document.documentElement.dataset.theme='${theme}';true`);
            const name=`toolbar-${tag}.md`,source=`# Toolbar ${tag} ${B}\n\nA paragraph of plain words to edit.\n\n- First point\n- Second point\n\n> A quoted line.\n\nThe last words.\n`;
            const hex=await upload(name,source);await open(hex,name);await waitFor(`!document.querySelector('.artifact-viewer-edit').hidden`,'owner edit ready',10000);
            const viewer=await ev(sizes('#artifact-viewer .artifact-viewer-markdown'));
            // 1. Edit is a pencil icon at 1280 (a phone folds it into the ⋯ menu as a worded item, #25475)
            if(w===1280) {
                const e=await ev(`(()=>{const b=document.querySelector('.artifact-viewer-edit');return{svg:!!b.querySelector('svg'),text:b.textContent.trim(),label:b.getAttribute('aria-label'),title:b.title,icon:b.classList.contains('btn-icon')};})()`);
                report[tag+' edit']=e;
                A.deepEqual(e,{svg:true,text:'',label:'Edit',title:'Edit',icon:true},'Edit is an icon button named Edit');
            }
            await shot(`viewer-${tag}`);
            await edit();await waitFor(`!!document.querySelector('.amd-pm p') && !!document.querySelector('.amd-live-tools button')`,'the Live editor',8000);
            await waitStable(ev,`[...document.querySelectorAll('.amd-live-tools button')].map(b=>{const r=b.getBoundingClientRect();return[r.x,r.y,r.width];})`,'toolbar laid out',40,{timeout:5000});
            // 2. One set of line icons, packed at the left in groups with one gap inside a group and one between groups
            const tools=await ev(`(()=>{const t=document.querySelector('.amd-live-tools'),tr=t.getBoundingClientRect();const bs=[...t.querySelectorAll('button')].filter(b=>b.getClientRects().length);return{left:tr.left,right:tr.right,buttons:bs.map(b=>{const r=b.getBoundingClientRect(),s=b.querySelector('svg'),sr=s&&s.getBoundingClientRect();return{key:[...b.classList].find(c=>c.startsWith('amd-live-')),svg:!!s,text:b.textContent.trim(),x:r.left,right:r.right,top:r.top,w:r.width,h:r.height,iw:sr?sr.width:0,color:getComputedStyle(b).color,opacity:getComputedStyle(b).opacity,label:b.getAttribute('aria-label')};})};})()`);
            report[tag+' tools']=tools;
            for(const b of tools.buttons) {
                A.ok(b.svg && b.text==='', `${tag}: ${b.key} is a line icon, not a letter or word (${JSON.stringify(b.text)})`);
                A.ok(b.label, `${tag}: ${b.key} keeps its name for a screen reader`);
            }
            A.ok(tools.buttons[0].x-tools.left<=8, `${tag}: the icons start at the toolbar's left (${tools.buttons[0].x-tools.left}px in)`);
            const iconSizes=new Set(tools.buttons.map(b=>Math.round(b.iw))),boxes=new Set(tools.buttons.map(b=>`${Math.round(b.w)}x${Math.round(b.h)}`));
            A.equal(iconSizes.size,1,`${tag}: one icon size (${[...iconSizes]})`);A.equal(boxes.size,1,`${tag}: one button size (${[...boxes]})`);
            const rows=[...new Set(tools.buttons.map(b=>Math.round(b.top)))],gaps=new Set();
            for(const y of rows){const row=tools.buttons.filter(b=>Math.round(b.top)===y);for(let i=1;i<row.length;i++)gaps.add(Math.round(row[i].x-row[i-1].right));}
            A.ok(gaps.size<=2 && Math.max(...gaps)<=16, `${tag}: even gaps, one inside a group and one between groups (${[...gaps]})`);
            A.ok(w!==1280 || rows.length===1, `${tag}: the toolbar is one row at 1280`);
            // undo and redo: the same colour and strength as the other icons once there is something to undo
            await ev(`(()=>{const p=document.querySelector('.amd-pm p');const r=document.createRange();r.selectNodeContents(p);r.collapse(false);const s=getSelection();s.removeAllRanges();s.addRange(r);document.querySelector('.amd-pm').focus();return true;})()`);
            await client.Input.insertText({text:' More'});await waitFor(`!document.querySelector('.amd-live-hist-undo').disabled`,'undo enabled',5000);
            await waitStable(ev,`getComputedStyle(document.querySelector('.amd-live-hist-undo')).color`,'undo colour settled',40,{timeout:5000});
            const hist=await ev(`(()=>{const c=s=>{const b=document.querySelector(s);return{color:getComputedStyle(b).color,opacity:getComputedStyle(b).opacity};};return{bold:c('.amd-live-bold'),undo:c('.amd-live-hist-undo')};})()`);
            report[tag+' undo']=hist;
            A.deepEqual(hist.undo,hist.bold,`${tag}: undo is drawn like the other icons`);
            // 3. the same text size as the viewer's, and even spacing between the editor's parts
            const editor=await ev(sizes('.amd-pm'));report[tag+' sizes']={viewer,editor};
            A.deepEqual(editor,viewer,`${tag}: the Live text is the viewer's size`);
            const spacing=await ev(`(()=>{const parts=[...document.querySelector('.amd-editor').children].filter(e=>e.getClientRects().length&&e.getBoundingClientRect().height>0);const out=[];for(let i=1;i<parts.length;i++)out.push([parts[i].className.split(' ')[0],Math.round(parts[i].getBoundingClientRect().top-parts[i-1].getBoundingClientRect().bottom)]);return out;})()`);
            report[tag+' spacing']=spacing;
            A.equal(new Set(spacing.map(s=>s[1])).size,1,`${tag}: one gap between the editor's parts (${JSON.stringify(spacing)})`);
            await shot(`live-${tag}`);
            await nativeClick('.amd-cancel');if(await ev(`!!document.querySelector('.amd-discard[open]')`)) await nativeClick('.amd-discard .btn-danger');
            await waitFor(`!document.querySelector('.amd-editor')`,'editor closed',5000);await nativeClick('.artifact-viewer-close');
            console.log(`PASS Edit icon, Live toolbar icons, spacing and text size ${tag}`);
        }
        if(process.env.MD_TOOLBAR_OUT) fs.writeFileSync(process.env.MD_TOOLBAR_OUT, JSON.stringify({fails,report},null,1));
    } finally { if(author)await author.stop().catch(()=>{});await removeBoards(ev,[B]);await client.close(); }
})().catch(error=>{console.error(error);process.exit(1);});
