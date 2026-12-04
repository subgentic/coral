// Shared Artifacts rows: full-list server sorts, table roles and alignment, narrow container steps,
// grouping and phone fact strips. Real folder/adapter/detail pane; stood-in file route on isolated server.
const assert = require('node:assert/strict');
const { assertContextNumbers } = require('./helpers/context_numbers');
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;
const { coralReady, framesJs } = require('./helpers/wait');
const { readRowsJs, assertSameHeight, assertHover, assertFocusSwap, assertPhoneStrip, assertRowNames } = require('./helpers/inbox_row_measure');
const WORLD = `(() => {
    const real = window.fetch; window.__ta = []; window.__star = [];
    const at = m => new Date(Date.now() - m * 60000).toISOString();
    const A = [
        { n: 1, name: 'beta-notes.txt', mt: 'text/plain', board: 'beta', m: 5, task: 12, title: 'Write the notes' },
        { n: 2, name: 'alpha-report.md', mt: 'text/markdown', board: 'alpha', m: 20, task: 7, title: 'Build the report' },
        { n: 3, name: 'beta-data.json', mt: 'application/json', board: 'beta', m: 40, task: 11, title: 'Export the data' },
        { n: 4, name: 'alpha-chart.png', mt: 'image/png', board: 'alpha', m: 60, task: 8, title: 'Draw the chart' },
        { n: 5, name: 'alpha-plan.md', mt: 'text/markdown', board: 'alpha', m: 90, task: 6, title: 'Plan the work' },
    ].map(a => ({ id: String(a.n).padStart(64, '0'), name: a.name, media_type: a.mt, size: 1000 * a.n, created_at: at(a.m), task_id: a.task, task_title: a.title, source: 'task', uri: 'coral://artifacts/' + String(a.n).padStart(64, '0'),
        available: true, inline: false, reference_count: 1, board_id: a.board, team: a.board, uploader: a.board === 'alpha' ? 'Writer' : 'Reviewer', produced_by: a.board === 'alpha' ? 'Writer' : 'Reviewer', goal_id: a.n === 5 ? null : a.n < 4 ? 7 : 8, goal_title: a.n === 5 ? '' : a.n < 4 ? 'Ship the report' : 'Publish the charts', tags: ['for review'], version: a.n === 1 ? 1 : 3, starred: a.n === 2 }));
    const json = (b, status = 200) => Promise.resolve(new Response(JSON.stringify(b), { status, headers: { 'content-type': 'application/json' } }));
    window.fetch = (u, o = {}) => {
        const url = new URL(String(u), location.origin), p = url.pathname, m = (o.method || 'GET').toUpperCase();
        const g=/^\\/api\\/board\\/[^/]+\\/goals\\/(\\d+)$/.exec(p);if(g&&m==='GET')return json({id:Number(g[1]),state:'active',driver:'Goal Driver'});
        if (p === '/api/team-artifacts' && m === 'GET') {
            window.__ta.push(url.search);
            const teams = url.searchParams.getAll('team'), q = (url.searchParams.get('q') || '').toLowerCase();
            const rows = A.filter(a => (!teams.length || teams.includes(a.board_id)) && (!q || a.name.includes(q)));
            const limit = Number(url.searchParams.get('limit') || 100);
            return json({ artifacts: rows.slice(0, limit), limit, offset: 0, has_more: rows.length > limit, truncated: false, total: rows.length, all: A.length,
                teams: [{ board_id: 'alpha', team: 'alpha', all: 3 }, { board_id: 'beta', team: 'beta', all: 2 }] });
        }
        const sr = /^\\/api\\/artifacts\\/([0-9a-f]{64})\\/star$/.exec(p); if (sr && (m === 'PUT' || m === 'DELETE')) { window.__star.push(m + ' ' + sr[1]); return json({ starred: m === 'PUT' }); }
        if (p === '/api/system/artifact-store/kept') return json({ kept: [] });
        let r = /^\\/api\\/artifacts\\/([0-9a-f]{64})$/.exec(p);
        if (r && m === 'GET') return Promise.resolve(new Response('the text of ' + r[1].replace(/^0+/, ''), { status: 200, headers: { 'content-type': 'text/plain' } }));
        if (/^\\/api\\/artifacts\\/[0-9a-f]{64}\\/(meta|readers|comments)/.test(p)) return json({ error: 'not found' }, 404);
        return real(u, o);
    };
    return true; })()`;
(async()=>{
 const {client,Page,Emulation,ev,waitFor,PRELOAD,install}=await connect();
 const shot=require('./helpers/scene_shots')(Page),scope='.ia-table',failures=[];
 try{
  await Page.enable();await Page.addScriptToEvaluateOnNewDocument({source:PRELOAD});
  for(const [width,height,mobile] of [[1280,800,false],[390,844,true]])for(const theme of ['light','dark']){
   await Emulation.setDeviceMetricsOverride({width,height,deviceScaleFactor:1,mobile});await Emulation.setTouchEmulationEnabled({enabled:mobile});
   await Page.navigate({url:BASE+'/'});await Page.loadEventFired();await install();await coralReady(ev,'startup','liveList','liveListLoaded','settings');await ev(WORLD);
   await ev(`localStorage.removeItem('coral-team-artifacts-filters:@inbox');localStorage.removeItem('coral-artifact-table-sort');document.documentElement.dataset.theme=${JSON.stringify(theme)};window.switchNavTab('hub-inbox');true`);
   await ev(`import((window.__coralStatic||'/static/')+'inbox_tab.js').then(m=>m.selectInboxTab('artifacts')).then(()=>true)`);
   await waitFor(`document.querySelectorAll('.ia-table .ir-row[data-key]').length===5`,'five shared artifact rows',12000);
   assert.equal(await ev(`document.querySelector('.ia-table').getAttribute('role')`),mobile?'list':'table');
   await client.Input.dispatchMouseEvent({type:'mouseMoved',x:1,y:1});await ev(`document.activeElement?.blur();true`);await ev(framesJs(3));
   await assertContextNumbers(ev,'artifacts shared row '+width,{need:2});
   const rest=await ev(readRowsJs(scope));await shot('artifacts-shared-'+width+'-'+theme);assertRowNames(rest);
   const toolbar=await ev(`(()=>{const c=document.querySelector('.artifact-table-controls'),r=c.closest('.list-bar-search-row'),f=r.querySelector('.list-bar-toggle'),h=r.querySelector('.inbox-folder-head'),b=c.getBoundingClientRect(),fb=f.getBoundingClientRect(),search=r.querySelector('input'),sb=search?.getBoundingClientRect();const boxes=[...r.parentElement.children,...document.querySelector('.team-artifacts-body').children].map(n=>{const a=n.getBoundingClientRect(),s=getComputedStyle(n);return {cls:n.className,top:a.top,bottom:a.bottom,margin:s.margin,padding:s.padding,position:s.position,display:s.display}});return {filterSeen:f.getClientRects().length>0,boxes,toolbarEnd:r.getBoundingClientRect().bottom,tableTop:document.querySelector('.ia-table').getBoundingClientRect().top,controls:b.top,filter:fb.top,center:b.top+b.height/2,filterCenter:fb.top+fb.height/2,searchCenter:sb?sb.top+sb.height/2:null,head:h.getBoundingClientRect().bottom,headShown:!!h.getClientRects().length,margins:[...c.querySelectorAll('button')].map(n=>{const s=getComputedStyle(n);return [s.marginTop,s.marginRight,s.marginBottom,s.marginLeft];})};})()`);
   if(mobile){assert.ok(!toolbar.filterSeen,'a phone bar is Sort and Group only, no filter icon (inbox mock v4, task #22620): '+JSON.stringify(toolbar));await waitFor(`[...document.querySelectorAll('.phone-bar-title-text')].some(n=>n.textContent==='Artifacts')`,'phone heading retains the Artifacts name',5000);}
   else {assert.ok(toolbar.tableTop-toolbar.toolbarEnd<=40,'desktop toolbar does not leave a redundant empty row: '+JSON.stringify(toolbar));assert.ok(toolbar.center>toolbar.head,'Group is on the row under the title, with the search and Filters (the Operator, task #23103): '+JSON.stringify(toolbar));assert.ok(Math.abs(toolbar.center-toolbar.filterCenter)<=2,'desktop Group and Filters are inline: '+JSON.stringify(toolbar));if(toolbar.searchCenter!==null)assert.ok(Math.abs(toolbar.center-toolbar.searchCenter)<=2,'desktop search and Filters are inline: '+JSON.stringify(toolbar));}
   assert.ok(toolbar.margins.every(a=>a.every(v=>v==='0px')),'artifact controls have no inherited button margins');
   if(!mobile){
    assert.ok(await ev(`document.querySelector('.ia-table .ir-name-cell').getBoundingClientRect().width>=150`),'default 1280 keeps a 150px Name track with Size and Team shown (inbox mock v4, task #22620)');
    assert.ok(await ev(`[...document.querySelectorAll('.ia-table .ir-head [data-col=type],.ia-table .ir-head [data-col=agent],.ia-table .ir-agent-name')].every(n=>n.getClientRects().length)`),'1280 retains Type and uploader names');
    assert.ok(await ev(`[...document.querySelectorAll('.ia-table [data-col=type] .artifact-type')].every(n=>n.getBoundingClientRect().width<=n.parentElement.getBoundingClientRect().width)`),'Markdown fits its Type track');
    // task #23638 (Codex Designer on a #23637 capture): at 1280 the team text ran 22 px over the uploader's avatar; a team's text ends inside its own cell, before the uploader's
    const teamOver=await ev(`[...document.querySelectorAll('.ia-table .ir-row[data-key]')].filter(r=>r.getClientRects().length).flatMap(r=>{const t=r.querySelector('[data-col=team]'),a=r.querySelector('[data-col=agent]');if(!t||!a||!t.getClientRects().length)return [];const g=document.createRange();g.selectNodeContents(t);const tr=g.getBoundingClientRect(),ar=a.querySelector('.ir-agent')?.getBoundingClientRect()||a.getBoundingClientRect();return tr.right>t.getBoundingClientRect().right+1||tr.right>ar.left+1?[{name:r.querySelector('.ir-name')?.textContent,textR:Math.round(tr.right),cellR:Math.round(t.getBoundingClientRect().right),agentL:Math.round(ar.left)}]:[]})`);
    assert.deepEqual(teamOver,[],'the team text stays inside its own cell and ends before the uploader avatar (task #23638): '+JSON.stringify(teamOver));
    // task #23100 (Fable on stage2): a long Uploaded by name ran on into the To review chip; it ends in an ellipsis inside its own cell, a gap before what the next cell shows (the chip)
    const keepBy=await ev(`(()=>{const n=document.querySelector('.ia-table .ir-row[data-key] [data-col=agent] .ir-agent-name'),k=n.textContent;n.textContent='Frontend Developer of the Release Team';return k;})()`);await ev(framesJs(3));await shot('artifacts-shared-long-uploader-'+width+'-'+theme);
    const by=await ev(`(()=>{const r=document.querySelector('.ia-table .ir-row[data-key]'),cell=r.querySelector('[data-col=agent]'),name=cell.querySelector('.ir-agent-name');const b=cell.querySelector('.ir-agent').getBoundingClientRect(),c=cell.getBoundingClientRect(),next=[...r.querySelectorAll('[data-col]')].filter(n=>n.getBoundingClientRect().width&&n.getBoundingClientRect().left>=c.right-1).sort((x,y)=>x.getBoundingClientRect().left-y.getBoundingClientRect().left).map(n=>(n.firstElementChild||n).getBoundingClientRect())[0],out={button:Math.round(b.right),cell:Math.round(c.right),next:next&&Math.round(next.left),cut:name.scrollWidth>name.clientWidth,ellipsis:getComputedStyle(name).textOverflow};name.textContent=${JSON.stringify(keepBy)};return out;})()`);
    assert.ok(by.button<=by.cell+1&&by.next-by.button>=8&&by.cut&&by.ellipsis==='ellipsis','a long Uploaded by name ends in an ellipsis in its own cell and keeps a gap before the next (task #23100): '+JSON.stringify(by));
    assert.ok(await ev(`[...document.querySelectorAll('.ia-table .ir-ver')].some(n=>n.textContent==='v1')`),'single-version files show v1');
    const cells=await ev(`(()=>{const h=document.querySelector('.ir-head'),r=document.querySelector('.ia-table .ir-row[data-key]');return [...h.children].filter(n=>n.getClientRects().length).map(n=>{const b=r.querySelector('[data-col="'+n.dataset.col+'"]');return {key:n.dataset.col,head:n.getBoundingClientRect()[['sel','name','goal','type','team'].includes(n.dataset.col)?'left':'right'],body:b?.getBoundingClientRect()[['sel','name','goal','type','team'].includes(n.dataset.col)?'left':'right']};});})()`);
    for(const c of cells)assert.ok(Math.abs(c.head-c.body)<=1,'header/body '+c.key+' align (Team starts under its header, inbox mock v4, task #22620) '+JSON.stringify(c));
    const listTop=await ev(`document.querySelector('.ia-table').getBoundingClientRect().top`);
    await ev(`document.querySelector('.ir-head [data-ir-ctl=selectall]').click();true`);
    assert.equal(await ev(`document.querySelectorAll('.ia-table .ir-row[data-key] input:checked').length`),5,'select-all selects the loaded files');
    await waitFor(`!!document.querySelector('.dt-bar-clear')`,'bulk controls',4000);
    assert.ok(Math.abs(await ev(`document.querySelector('.ia-table').getBoundingClientRect().top`)-listTop)<=1,'selecting files does not move the table');
    await ev(`document.querySelector('.dt-bar-clear').click();true`);
    assert.equal(await ev(`document.querySelectorAll('.ia-table .ir-row[data-key] input:checked').length`),0,'clear resets selection');
    assert.ok(Math.abs(await ev(`document.querySelector('.ia-table').getBoundingClientRect().top`)-listTop)<=1,'clearing selection does not move the table');
   }
   if(mobile){assertPhoneStrip(rest);assert.ok(await ev(`[...document.querySelectorAll('.artifact-fact-strip')].every(n=>n.getBoundingClientRect().height<25&&n.textContent.length>0)`),'phone fact strips stay one line');
    await ev(`document.querySelector('.ia-table .ir-name').dispatchEvent(new PointerEvent('pointerdown',{bubbles:true,pointerType:'touch',clientX:100,clientY:410}));true`);
    await waitFor(`document.querySelectorAll('.ia-table .ir-row[data-key] input:checked').length===1`,'long hold selects first file',4000);
    assert.ok(await ev(`document.querySelector('.artifact-table-controls').closest('.list-bar-search-row').getBoundingClientRect().height<=48`),'phone selection stays one compact toolbar row');
    await ev(`const first=document.querySelector('.ia-table .ir-name');first.dispatchEvent(new PointerEvent('pointerup',{bubbles:true,pointerType:'touch'}));first.click();document.querySelectorAll('.ia-table .ir-name')[1].click();true`);
    assert.equal(await ev(`document.querySelectorAll('.ia-table .ir-row[data-key] input:checked').length`),2,'tap in phone selection mode adds a second file');
    assert.equal(await ev(`!!document.querySelector('.inbox-detail-pane:not([hidden])')`),false,'hold and selection tap do not open detail');
    await ev(`document.querySelector('.dt-bar-cancel').click();true`);
    assert.equal(await ev(`document.querySelectorAll('.ia-table .ir-row[data-key] input:checked').length`),0,'phone Cancel clears selection');
    for(const word of ['name','size','type','newest']){
     await ev(`window.__ta=[];document.querySelector('.artifact-table-controls button').click();true`);await waitFor(`window.__ta.some(s=>new URLSearchParams(s).get('sort')===${JSON.stringify(word)})`,'phone sort asks '+word,6000);
    }
   }else{
    assertSameHeight(rest, 'desktop Files table: '); // task #22901: every item row keeps its hover line
    await assertHover({ev,Input:client.Input,framesJs,scope,sel:'.ir-row[data-key]',rest,zone:185});
    await assertFocusSwap({ev,Input:client.Input,framesJs,scope,sel:'.ir-row[data-key]',rest,zone:185});
    for(const [key,words] of Object.entries({name:['name','name_desc'],goal:['goal','goal_desc'],type:['type','type_desc'],size:['size','size_asc'],team:['team','team_desc'],agent:['uploader','uploader_desc'],status:['status','status_desc'],time:['newest','oldest']})){
     for(let n=0;n<2;n++){
      await ev(`window.__ta=[];document.querySelector('.ir-head [data-ir-ctl="sort:${key}"]').click();true`);
      await waitFor(`window.__ta.some(s=>new URLSearchParams(s).get('sort')===${JSON.stringify(words[n])})`,key+' server order '+words[n],6000);
      await waitFor(`document.querySelector('.ir-head [data-col="${key}"]').getAttribute('aria-sort')===${JSON.stringify((key==='size'||key==='time')?(n?'ascending':'descending'):(n?'descending':'ascending'))}`,key+' aria-sort',6000);
      const overlap=await ev(`(()=>{const hs=[...document.querySelector('.ir-head').children].filter(n=>n.getClientRects().length).sort((a,b)=>a.getBoundingClientRect().left-b.getBoundingClientRect().left);return hs.flatMap((h,i)=>{const a=h.querySelector('.ir-sort-arrow'),text=h.querySelector('.ir-head-text'),next=hs[i+1];return a?.textContent&&next&&a.getBoundingClientRect().right>next.getBoundingClientRect().left-1?[h.dataset.col]:[];});})()`);
      assert.deepEqual(overlap,[],'sorted header arrows do not touch the next header on screen (the star is drawn first, task #22620)');
     }
    }
    await ev(`document.querySelector('.artifact-table-controls button').click();true`);await waitFor(`document.querySelectorAll('.ia-table > .ir-group').length>=2`,'goal groups',6000);
    assert.ok(await ev(`[...document.querySelectorAll('.ir-group .ir-row')].every(r=>r.dataset.depth==='1'&&!r.querySelector('[data-col=goal]')&&![...r.querySelectorAll('[data-col=team]')].some(n=>n.getClientRects().length))`),'group children inherit goal and team');
    await waitFor(`!!document.querySelector('.ia-table .ir-goal .ir-agent') && [...document.querySelectorAll('.ia-table .ir-goal .ir-status')].some(n=>n.textContent==='Active')`,'real goal metadata in group heads',6000);
    assert.ok(await ev(`[...document.querySelectorAll('.ia-table .artifact-goal-caption')].every(n=>/artifacts?/.test(n.textContent))`),'group head artifact summary');
    assert.ok(await ev(`[...document.querySelectorAll('.artifact-goal-head')].some(n=>n.textContent.includes('No goal')&&!n.querySelector('.ir-kind-goal,.ir-flag'))`),'No goal has no goal flag');
    assert.equal(await ev(`(()=>{const heads=[...document.querySelectorAll('.artifact-goal-head')].filter(n=>!n.textContent.includes('No goal')&&n.getClientRects().length),box=[...document.querySelectorAll('.artifact-child [data-ir-ctl=select]')].find(b=>b.getClientRects().length),L=e=>Math.round(e.getBoundingClientRect().left);return heads.length>0&&!!box&&heads.every(n=>!n.querySelector('[data-ir-ctl=select]')&&Math.abs(L(n.querySelector('.ir-kind'))-L(box))<=2)?true:JSON.stringify({heads:heads.map(n=>[L(n.querySelector('.ir-kind')),!!n.querySelector('[data-ir-ctl=select]')]),box:box&&L(box)});})()`),true,'a goal head has no checkbox, and its flag lines up with the boxes its files keep (task #24167)');
    assert.ok(await ev(`[...document.querySelectorAll('.artifact-goal-head')].every(n=>n.querySelector('.ir-team .team-label-link'))`),'goal heads retain Team links');
    assert.ok(await ev(`[...document.querySelectorAll('.artifact-child .ir-name-cell')].every(n=>getComputedStyle(n,'::after').content==='none')`),'child rails have no horizontal tick');
    await shot('artifacts-grouped-'+width+'-'+theme);
    await ev(`document.querySelector('.ir-head [data-ir-ctl="sort:name"]').click();true`);await waitFor(`!document.querySelector('.ia-table > .ir-group')`,'sort leaves grouping',6000);
    await ev(`document.querySelector('.ia-table .ir-name').click();true`);await waitFor(`!!document.querySelector('.inbox-detail-pane:not([hidden])')`,'detail pane opens',6000);
    for(const grouped of [false,true]){
     if(grouped){await ev(`[...document.querySelectorAll('.artifact-table-controls button')].find(b=>/^Group/.test(b.textContent)).click();true`);await waitFor(`!!document.querySelector('.ia-table > .ir-group')`,'narrow grouped table',6000);}
     for(const size of [1050,930,900,870,830,770,650,550,430]){
      await ev(`document.querySelector('.inbox-artifacts-table').style.width='${size}px';true`);await ev(framesJs(3));
      const bounds=await ev(`(()=>{const l=document.querySelector('.ia-table');return {w:l.clientWidth,s:l.scrollWidth}})()`);if(bounds.s>bounds.w+1)failures.push('container '+size+' grouped '+grouped+' overflow '+JSON.stringify(bounds));
     }
    }
    await ev(`document.querySelector('.inbox-artifacts-table').style.width='';document.querySelector('.detail-close')?.click();true`);
   }
   if(mobile){
    await ev(`[...document.querySelectorAll('.artifact-table-controls button')].find(b=>b.textContent.startsWith('Group:')).click();true`);
    await waitFor(`!!document.querySelector('.ia-table > .ir-group')`,'phone goal groups',6000);
    await waitFor(`[...document.querySelectorAll('.ia-table .ir-goal .ir-status')].some(n=>n.textContent==='Active')`,'phone goal metadata',6000);
    assert.deepEqual(await ev(`[...document.querySelectorAll('.artifact-table-controls button')].filter(b=>b.getClientRects().length).map(b=>b.textContent.replace(/:.*/,''))`),['Sort','Group'],'the phone bar stays Sort and Group through grouped goal metadata redraws (inbox mock v4, task #22620)');
    assert.ok(await ev(`[...document.querySelectorAll('.ir-group .artifact-fact-strip')].every(n=>!n.querySelector('[data-goal-link],.ir-link'))`),'phone children omit the repeated goal link');
    assert.ok(await ev(`[...document.querySelectorAll('.artifact-goal-head')].every(n=>n.querySelector('.ir-team .team-label-link'))`),'goal heads retain Team links');
    assert.ok(await ev(`[...document.querySelectorAll('.artifact-child .ir-name-cell')].every(n=>getComputedStyle(n,'::after').content==='none')`),'child rails have no horizontal tick');
    await shot('artifacts-grouped-'+width+'-'+theme);
   }

   await ev(`document.querySelector('.ia-table .ir-row[data-key] .ir-name').click();true`);await waitFor(`!!document.querySelector('.artifact-sheet-head')`,'the sheet opens',6000);await ev(`(()=>{const b=document.querySelector('.details-toggle');if(b&&b.getAttribute('aria-expanded')!=='true')b.click();return true})()`);await waitFor(`[...document.querySelectorAll('[data-task-link]')].some(a=>a.getClientRects().length)`,'the sheet shows its task',4000);await assertContextNumbers(ev,'artifacts sheet '+width,{need:1,tasks:1});await ev(`document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}));true`);await ev(framesJs(3));
  }
  assert.deepEqual(failures,[],'all narrow container checks');
 }finally{await client.close();}
 console.log('artifacts_shared_row_browser: ok');
})().catch(e=>{console.error(e);process.exit(1);});
