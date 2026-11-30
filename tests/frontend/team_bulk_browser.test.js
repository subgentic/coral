// #7818: Goals and Artifacts selection survives filtering; per-item actions keep failures selected.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const { removeBoards } = require('./helpers/board_cleanup');
const BASE = require('./test_base').BASE;
const { coralReady } = require('./helpers/wait');
(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const B = 'bulk-' + Date.now().toString(36), A = 'a'.repeat(64), C = 'b'.repeat(64);
    const api = (method, path, body) => ev(`fetch(${JSON.stringify(path)}, {method:${JSON.stringify(method)},headers:{'Content-Type':'application/json'},body:${body ? JSON.stringify(JSON.stringify(body)) : 'undefined'}}).then(async r=>({status:r.status,body:await r.json()}))`);
    const shot = async name => { const dir=process.env.CORAL_SCREENSHOT_DIR;if(!dir)return;const fs=require('node:fs');fs.mkdirSync(dir,{recursive:true});fs.writeFileSync(`${dir}/${name}.png`,Buffer.from((await Page.captureScreenshot({format:'png'})).data,'base64')); };
    const q = selector => `document.querySelector(${JSON.stringify(selector)})`;
    // Phone artifact actions live in More (#13396); use the same labelled menu a person opens.
    const artifactAction = async label => {
        await ev(`document.querySelector('#team-panel-artifacts .dt-bar-more-toggle').click(); true`);
        const item = `[...document.querySelectorAll('#team-panel-artifacts [role="menuitem"]')].find(b => b.textContent.trim() === ${JSON.stringify(label)} && !b.disabled && b.getClientRects().length)`;
        await waitFor(`!!(${item})`, `artifact selection menu: ${label}`);
        await ev(`${item}.click(); true`);
    };

    const search = async (panel, value) => { await ev(`(()=>{const i=${q(panel+' .list-bar-search')};i.value=${JSON.stringify(value)};i.dispatchEvent(new Event('input',{bubbles:true}));i.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true}));return true;})()`); };
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({source:PRELOAD});
        await Emulation.setDeviceMetricsOverride({width:1280,height:800,deviceScaleFactor:1,mobile:false});
        await Page.navigate({url:BASE+'/'}); await Page.loadEventFired(); await install(); await coralReady(ev, 'startup', 'liveList', 'liveListLoaded', 'settings');
        await api('POST',`/api/board/${B}/subscribe`,{subscriber_id:'orch',job_title:'Orchestrator'});
        for (const title of ['Alpha goal','Beta goal']) { const r=await api('POST',`/api/board/${B}/goals`,{title,subscriber_id:'Operator',done_when:'Ready'}); assert.ok(r.status<300,JSON.stringify(r)); }
        await api('POST',`/api/board/${B}/tasks`,{title:'No goal task',created_by:'orch'});
        await ev(`window.openTeamPage(${JSON.stringify(B)},{tab:'goals'});true`);
        const G='#team-panel-goals';
        // the team's Goals are the shared Goals ledger rows (dec941ea7f): a goal is a .goal-decision-head, the tasks with no goal are the one row of their own list under them
        const NOGOAL = G+' [aria-label="Tasks with no goal"] .ir-row', ALL = G+' [data-ir-ctl=selectall]';
        await waitFor(`!!${q(ALL)} && document.querySelectorAll('${G} .goal-decision-head').length === 2 && !!${q(NOGOAL)}`,'goals and no-goal row',15000);
        assert.equal(await ev(`!${q(NOGOAL+' [data-ir-ctl=select]')}`),true,'navigation row cannot be selected');
        await ev(`${q(ALL)}.click();true`);
        await waitFor(`!!${q(G+' .dt-bar-count')}`,'the selection bar (its code loads on the first selection)',8000);
        assert.equal(await ev(`${q(G+' .dt-bar-count')}.textContent`),'2 selected');
        await search(G,'Beta');
        await waitFor(`document.querySelectorAll('${G} .goal-decision-head').length===1`,'filtered goals');
        assert.equal(await ev(`${q(G+' .dt-bar-count')}.textContent`),'2 selected');
        await ev(`${q(G+' .dt-bar-action')}.click();true`);
        await waitFor(`!!${q(G+' .dt-bar-text')}`,'close reason');
        assert.equal(await ev(`${q(G+' .dt-bar-apply')}.disabled`),true,'reason is required');
        const formLayout = await ev(`(()=>{const b=${q(G+' .dt-bar')},r=s=>b.querySelector(s).getBoundingClientRect();return {step:r('.dt-bar-step').top,count:r('.dt-bar-count').top,clear:r('.dt-bar-clear').top,searchTop:${q(G+' .list-bar-search')}.getBoundingClientRect().top,search:${q(G+' .list-bar-search')}.getBoundingClientRect().width,reason:r('.dt-bar-text').width};})()`);
        assert.ok(formLayout.step>formLayout.count+20 && Math.abs(formLayout.clear-formLayout.count)<12 && Math.abs(formLayout.searchTop-formLayout.clear)<2 && formLayout.search>=200 && formLayout.reason>=200,JSON.stringify(formLayout));
        await shot('goals-close-selected');
        assert.equal(await ev(`document.activeElement.classList.contains('dt-bar-keep')`),true,'destructive choice starts on Keep');
        await ev(`(()=>{const i=${q(G+' .dt-bar-text')};i.value='Finished together';i.dispatchEvent(new Event('input',{bubbles:true}));${q(G+' .dt-bar-apply')}.click();return true;})()`);
        await waitFor(`!${q(G+' .team-toolbar-selecting')}`,'selection clears after closing',10000);
        const goals=(await api('GET',`/api/board/${B}/goals`)).body;
        assert.ok((Array.isArray(goals)?goals:goals.goals).every(g=>g.state==='done'),'both selected goals close, including the hidden one');
        // Stub artifact storage; never delete real files. One failure must remain selected.
        await ev(`(()=>{const original=fetch.bind(window);window.__deletes=[];window.__downloads=[];window.__fail=true;let items=[{id:'${A}',uri:'coral://artifacts/${A}',name:'Alpha.txt',available:true},{id:'${C}',uri:'coral://artifacts/${C}',name:'Beta.txt',available:true},{id:'${'c'.repeat(64)}',name:'Unverified',available:false,provenance:'unverified'}];const json=(b,status=200)=>Promise.resolve(new Response(JSON.stringify(b),{status,headers:{'Content-Type':'application/json'}}));HTMLAnchorElement.prototype.click=function(){if(this.download)window.__downloads.push(this.download);};window.fetch=(u,o={})=>{const url=new URL(String(u),location.origin);if(url.pathname==='/api/board/${B}/artifacts'){const filter=url.searchParams.get('q')||'';const rows=items.filter(i=>i.name.toLowerCase().includes(filter.toLowerCase()));return json({project:'${B}',artifacts:rows,total:rows.length,all:items.length,has_more:false});}if(url.pathname==='/api/system/artifact-store/kept')return json({kept:[]});if((o.method||'GET')==='DELETE'&&url.pathname.startsWith('/api/artifacts/')){const id=url.pathname.split('/').pop();window.__deletes.push(id);if(id==='${C}'&&window.__fail)return json({error:'try again'},500);items=items.filter(i=>i.id!==id);return json({ok:true});}return original(u,o);};return true;})()`);
        await Emulation.setDeviceMetricsOverride({width:390,height:844,deviceScaleFactor:1,mobile:true});
        await ev(`window.openTeamPage(${JSON.stringify(B)},{tab:'artifacts'});true`);
        const P='#team-panel-artifacts';
        await waitFor(`${q(P+' tbody')}?.children.length===3`,'artifact rows',15000);
        // a phone selects by a long press (#12230: the shared phone form has no Select button and no checkboxes); a key then adds the second file
        // the page is still settling when the rows first appear (the files strip and the search row finish loading and move the table): press only once the row has held still for 400 ms and the point is on the row, or the finger lands on whatever moved into that spot
        { const at1 = await ev(`new Promise((res,rej)=>{const sel='${P} tbody tr .dt-mail-title, ${P} tbody tr .dt-primary';let last='',n=0,t0=performance.now();const tick=()=>{const el=document.querySelector(sel);const r=el&&el.getBoundingClientRect();const x=r?Math.round(r.left+r.width/2):0,y=r?Math.round(r.top+r.height/2):0;const on=r&&r.width>0&&el.closest('tr').contains(document.elementFromPoint(x,y));const k=on?x+','+y:'';n=k&&k===last?n+1:0;last=k;if(n>=8)return res({x,y});if(performance.now()-t0>10000)return rej(new Error('the first row never held still under its point'));setTimeout(tick,50);};tick();})`);
          const tt = type => client.Input.dispatchTouchEvent({ type, touchPoints: type === 'touchEnd' ? [] : [{ x: at1.x, y: at1.y, id: 1 }] });
          await tt('touchStart'); await waitFor(`/1 selected/.test(((document.querySelector('${P} .dt-bar'))||{}).textContent||'')`, 'a long press selects the first file (the finger is held until it does)', 20000); await tt('touchEnd'); } // (a fixed 700 ms hold ends early when a slow CPU runs the press timer late)
        await waitFor(`/1 selected/.test(((document.querySelector('${P} .dt-bar'))||{}).textContent||'')`,'a long press selects the first file',5000);
        { const at2 = await ev(`(()=>{const ok=[...document.querySelectorAll('${P} tbody tr')].filter(tr=>tr.querySelector('.dt-check input:not(:disabled)'));const r=ok[1].querySelector('.dt-mail-lead').getBoundingClientRect(); /* the row's circle: a tap adds it while selecting */return {x:Math.round(r.left+r.width/2),y:Math.round(r.top+r.height/2)};})()`);
          for (const type of ['touchStart', 'touchEnd']) { await client.Input.dispatchTouchEvent({ type, touchPoints: type === 'touchEnd' ? [] : [{ x: at2.x, y: at2.y, id: 1 }] }); await new Promise(r => setTimeout(r, 60)); } } // sleep-ok: a tap while selecting adds the row
        assert.equal(await ev(`${q(P+' .dt-bar-count')}.textContent`),'2 selected','unverified excluded');
        await ev(`(async()=>{const n=await import((window.__coralStatic||'/static/')+'notifications.js');n.showToast('Closed 2 goals',false,60000);return true;})()`);
        await waitFor(`document.getElementById('notices').getBoundingClientRect().top>=document.getElementById('local-auth-banner').getBoundingClientRect().bottom+7`,'toast below sign-in banner');
        await ev(`document.getElementById('local-auth-banner').hidden=true;true`);
        // the card sits under what is above it: the app bar, the team page's own header (its name and status, #10359), its tab strip (#11026, deb232e69) and the filter box under it, which the card clears (#10458); never the hidden banner
        await waitFor(`(()=>{const e=s=>{const x=document.querySelector(s);return x&&x.getClientRects().length?x.getBoundingClientRect().bottom:0;};const above=Math.max(e('header.top-bar'),e('#team-page-head'),e('#team-tabs-row'));const f=[...document.querySelectorAll('input.field,input[type=search],input[type=text],select,textarea,button.view-list-trigger')].map(x=>x.getBoundingClientRect()).filter(b=>b.width>0&&b.height>0&&b.bottom>above&&b.top<above+80&&!document.getElementById('notices').contains(document.elementFromPoint(b.left+1,b.top+1))).reduce((m,b)=>Math.max(m,b.bottom),0);return document.getElementById('notices').getBoundingClientRect().top<=Math.max(above,f)+9;})()`,'toast follows hidden banner');
        await ev(`document.getElementById('local-auth-banner').hidden=false;true`);
        await waitFor(`document.getElementById('notices').getBoundingClientRect().top>=document.getElementById('local-auth-banner').getBoundingClientRect().bottom+7`,'toast follows restored banner');
        await waitFor(`Number(getComputedStyle(document.querySelector('.toast.toast-front')).opacity)>=0.99`,'toast entrance finishes');
        await shot('artifacts-selected-phone');
        await ev(`document.documentElement.style.fontSize='200%';document.documentElement.setAttribute('data-theme','light');true`);
        await waitFor(`document.getElementById('notices').getBoundingClientRect().top>=document.getElementById('local-auth-banner').getBoundingClientRect().bottom+7`,'large-text toast clears banner');
        assert.ok(await ev(`document.documentElement.scrollWidth<=innerWidth+1`),'large-text selection has no sideways overflow');
        await shot('artifacts-selected-phone-200-light');
        await ev(`document.documentElement.style.removeProperty('font-size');document.documentElement.setAttribute('data-theme','dark');true`);
        await search(P,'Beta'); await waitFor(`${q(P+' tbody')}?.children.length===1`,'filtered artifact');
        await artifactAction('Download');
        await waitFor(`window.__downloads.length===2`,'both downloads');
        assert.deepEqual((await ev(`window.__downloads`)).sort(),['Alpha.txt','Beta.txt']);
        await search(P,''); await waitFor(`${q(P+' tbody')}?.children.length===3`,'clear artifact filter');
        await ev(`[...document.querySelectorAll('${P} tbody .dt-check input:not(:disabled)')].forEach(c=>c.click());true`);
        // #13949: the metadata route says which files other teams hold too (held_by_teams, 2 or more): the confirmation counts them; with none, its words are as they were
        await ev(`(()=>{const prev=window.fetch;window.__metaQueue=[];window.fetch=(u,o={})=>{const m=new URL(String(u),location.origin).pathname.match(/^\\/api\\/artifacts\\/([0-9a-f]{64})\\/meta$/);if(m)return new Promise(resolve=>window.__metaQueue.push({hex:m[1],answer:n=>resolve(new Response(JSON.stringify(n?{held_by_teams:n}:{}),{status:200,headers:{'Content-Type':'application/json'}}))}));return prev(u,o);};return true;})()`); // every metadata read waits until the test answers it
        const confirmText = () => ev(`${q(P+' .dt-bar-confirm')}?.textContent || ''`);
        const queued = () => ev(`window.__metaQueue.length`);
        // 1) the confirmation asks once per file however often it is drawn; with nothing answered it says nothing about other teams
        await artifactAction('Delete');
        await waitFor(`window.__metaQueue.length===2`, 'one read for each selected file', 8000);
        assert.ok(!/other teams/.test(await confirmText()), 'before any answer the confirmation says nothing about other teams');
        // 2) cancel, reselect, THEN the old answer arrives: it must not show in the new confirmation
        await ev(`${q(P+' .dt-bar-keep')}.click();true`);
        await artifactAction('Delete');
        await waitFor(`window.__metaQueue.length===4`, 'the new confirmation asks again', 8000);
        await ev(`window.__metaQueue[0].answer(3);window.__metaQueue[1].answer(3);true`); // the two answers to the cancelled confirmation, late
        await new Promise(r => setTimeout(r, 300)); // sleep-ok: the late answers have had their turn
        assert.ok(!/other teams/.test(await confirmText()), 'a late answer to the cancelled confirmation is dropped: ' + await confirmText());
        // 3) the new confirmation's own answer shows
        await ev(`window.__metaQueue[2].answer(3);window.__metaQueue[3].answer(0);true`);
        await waitFor(`/1 of these is also in other teams and goes there too/.test(${q(P+' .dt-bar-confirm')}?.textContent || '')`, 'the new answer is counted', 8000);
        assert.match(await confirmText(), /^Delete 2 artifacts\? 1 of these is also in other teams and goes there too\. Their links will become unavailable\./);
        await ev(`window.__metaQueue=[];true`);
        assert.deepEqual(await ev(`window.__deletes`),[],'Delete first asks');
        await ev(`${q(P+' .dt-bar-keep')}.click();true`); assert.deepEqual(await ev(`window.__deletes`),[],'Keep does not delete');
        await artifactAction('Delete');
        await ev(`${q(P+' .dt-bar .dt-danger')}.click();true`);
        await waitFor(`window.__deletes.length===2 && ${q(P+' .dt-bar-count')}?.textContent==='1 selected'`,'failed artifact remains selected',10000);
        await ev(`window.__fail=false;true`);
        await artifactAction('Delete');
        await ev(`${q(P+' .dt-bar .dt-danger')}.click();true`);
        await waitFor(`window.__deletes.length===3 && !${q(P+' .team-toolbar-selecting')}`,'retry completes',10000);
        console.log('PASS Goals/Artifacts bulk actions: filtering, required reason, eligibility, confirmation and partial failure');
    } finally { await removeBoards(ev,[B]).catch(()=>{}); await client.close(); }
})().catch(e=>{console.error(e);process.exitCode=1;});
