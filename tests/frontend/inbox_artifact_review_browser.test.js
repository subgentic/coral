// #8628: for-review artifacts join Needs you; ten per producer, overflow disclosed,
// preview stays in Inbox, and Approve (which replaced Mark reviewed, #136584) takes the row out, tells the uploader once and shows the viewer's "Approved" state; Request changes asks the uploader through a comment.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const YES = "(()=>{const m=document.getElementById('confirm-modal');if(m&&getComputedStyle(m).display!=='none')document.getElementById('confirm-modal-yes').click();return true})()"; // an unopened file asks 'Approve without opening?' (#11999)
const { connect } = require('./agent_view_harness');
const { removeBoards } = require('./helpers/board_cleanup');
const BASE = require('./test_base').BASE;
const { coralReady } = require('./helpers/wait');
(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const team = 'review-inbox-' + Date.now().toString(36), failures = [];
    const row = name => `[...document.querySelectorAll('#group-table-view .nl-row.nl-file')].find(r=>r.textContent.includes(${JSON.stringify(name)}))`; // the ledger's file rows (#22094)
    const rows = `document.querySelectorAll('#group-table-view .nl-row.nl-file')`;
    const expand = () => ev(`document.querySelectorAll('#group-table-view .nl-group-toggle[aria-expanded="false"]').forEach(b => b.click()); true`); // the groups are closed until a question is waiting
    const viewerOpen = async name => { await ev(`(() => { const c = document.querySelector('#artifact-viewer .artifact-viewer-close'); if (c && c.getClientRects().length) c.click(); return true; })()`); await expand(); await ev(`(${row(name)}).querySelector('.nl-file-open').click();true`); await waitFor(`(() => { const d = document.querySelector('#artifact-viewer'), b = d?.querySelector('.artifact-review-approve'); return d && !d.hidden && !d.hasAttribute('aria-busy') && b && !b.hidden && !b.disabled && b.getClientRects().length; })()`,'the prepared viewer of '+name,10000); }; // decisions are the viewer's: the file row opens it once
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({source:PRELOAD}); await Page.addScriptToEvaluateOnNewDocument({ source: `localStorage.setItem('coral-inbox-needs-filters', JSON.stringify({ sort: 'oldest' }));` }); // the Inbox's list is read before a test can set its order: oldest first, set before the page loads (newest first is the default, #11552)
        for (const width of [1280,1024,390,360]) { // 360 is the narrow phone (#9922)
            try {
                await Emulation.setDeviceMetricsOverride({width,height:900,deviceScaleFactor:1,mobile:width<=390});
                await Emulation.setTouchEmulationEnabled({enabled:width<=390});
                await Page.navigate({url:BASE+'/'}); await Page.loadEventFired(); await install();
                await coralReady(ev, 'startup', 'liveList', 'liveListLoaded', 'settings');
                assert.equal(await ev(`fetch('/api/board/${team}/subscribe',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({subscriber_id:'Review Writer',job_title:'Writer'})}).then(r=>r.status)`),200);
                // Mock only artifact storage; the team exists through the real board API.
                await ev(`(() => {
                    localStorage.removeItem('coral-inbox-needs-filters'); localStorage.removeItem('coral-inbox-needs-tab');
                    const style=document.createElement('style'); style.textContent='*,*::before,*::after{transition:none!important;animation:none!important}';document.head.append(style);
                    window.__reviewWrites=[];window.__reviewFail=false;window.__decisions=[];window.__comments=[];
                    window.__reviewItems=Array.from({length:13},(_,i)=>({id:(i+1).toString(16).padStart(64,'0'),name:'Review file '+String(i+1).padStart(2,'0')+'.txt',media_type:'text/plain',size:30,created_at:new Date(Date.now()-(20-i)*60000).toISOString(),task_id:0,source:'upload',available:true,session_id:i<11?'writer-a':'writer-b',produced_by:i<11?'Writer A':'Writer B',tags:['for review','internal'],uri:'coral://artifacts/'+(i+1).toString(16).padStart(64,'0')}));
                    window.__reviewItems[2].version=3; window.__reviewItems[2].versions=3; // file 03 is the third version of its file; versions 1 and 2 were decided long ago (#11890): the list says so, no request does
                    window.__versionCalls=[];
                    const original=window.fetch, json=(body,status=200)=>Promise.resolve(new Response(JSON.stringify(body),{status,headers:{'Content-Type':'application/json'}}));
                    window.fetch=(url,opts={})=>{
                        const reviewPageURL = new URL(String(url), location.href), reviewPage = reviewPageURL.pathname === '/api/team-artifacts' ? window.__reviewFixturePage(reviewPageURL, location.href, {'${team}': window.__reviewItems}) : null; if (reviewPage) return json(reviewPage); const u=window.__reviewFixtureURL(String(url), location.origin);
                        if(u.pathname.endsWith('/review-drafts'))return json({drafts_supported:false,drafts:[],count:0,revision:0,can_write:false,can_send:false});
                        if(u.pathname==='/api/operator-asks')return json(window.__asks||[]);
                        if(u.pathname==='/api/board/${team}/artifacts'){
                            const items=window.__reviewItems.filter(a=>!u.searchParams.has('tag')||a.tags.includes(u.searchParams.get('tag'))),offset=Number(u.searchParams.get('offset')||0),limit=Number(u.searchParams.get('limit')||100);
                            return json({project:'${team}',artifacts:items.slice(offset,offset+limit),has_more:offset+limit<items.length});
                        }
                        if(u.pathname.startsWith('/api/artifacts/')&&u.pathname.endsWith('/star')&&u.pathname.split('/').length===5&&(opts.method==='PUT'||opts.method==='DELETE')){ const id=u.pathname.split('/')[3], it=window.__reviewItems.find(x=>x.id===id); if(!it)return json({error:'not found'},404); it.starred=opts.method==='PUT'; window.__starCalls=(window.__starCalls||[]).concat(opts.method+' '+id); return json({starred:it.starred}); } // what the server does: the next list says it
                        if(u.pathname.startsWith('/api/board/${team}/artifacts/')&&u.pathname.endsWith('/review')&&opts.method==='POST'){
                            if(window.__reviewFail)return json({error:'Review save failed'},500);
                            const id=u.pathname.split('/').at(-2),body=JSON.parse(opts.body),it=window.__reviewItems.find(a=>a.id===id);window.__decisions.push({id,decision:body.decision,note:body.note});
                            if(body.decision==='approve'){it.tags=it.tags.filter(t=>t!=='for review'&&t!=='read'&&t!=='changes requested').concat('approved');it.review={state:'approved',at:new Date().toISOString()};}
                            else{it.tags=[...new Set(it.tags.concat('for review','changes requested'))].filter(t=>t!=='read');}  // the real route takes 'read' off: it is something to read again (artifact_reviews.go)
                            return json({id,state:body.decision==='approve'?'approved':'changes requested',changed:true,tags:it.tags,review:it.review||null,delivered:body.decision==='approve'||body.decision==='deny',to:'Writer'});
                        }
                        if(u.pathname.endsWith('/versions'))window.__versionCalls.push(u.pathname);
                        if(u.pathname.startsWith('/api/artifacts/')&&u.pathname.endsWith('/versions')&&window.__twoVersions){const d=u.pathname.split('/')[3],old=(99).toString(16).padStart(64,'0');return json([{digest:old,version:1,versions:2,is_latest:false,name:'Review file 01.txt',size:30,media_type:'text/plain',at:new Date(Date.now()-3600000).toISOString(),uploader:'Writer A',role:'Writer'},{digest:d,version:2,versions:2,is_latest:true,name:'Review file 01.txt',size:30,media_type:'text/plain',at:new Date().toISOString(),uploader:'Writer A',role:'Writer'}]);}
                        if(u.pathname.startsWith('/api/artifacts/')&&u.pathname.endsWith('/comments')&&opts.method==='POST'){const b=JSON.parse(opts.body);window.__comments.push(b);return json({id:7,body:b.body,anchor:b.anchor,author_kind:'owner',author_name:'You',state:'open',created_at:new Date().toISOString(),replies:[]},201);}
                        if(u.pathname.startsWith('/api/artifacts/')&&u.pathname.endsWith('/comments/7/send')){const b=JSON.parse(opts.body);window.__comments.push({sent:b.agents});return json({ok:true,results:[{agent:b.agents[0],state:'sent',ask_id:1}]});}
                        if(u.pathname.startsWith('/api/board/${team}/artifacts/')&&u.pathname.endsWith('/tags')){
                            if(window.__reviewFail)return json({error:'Review save failed'},500);
                            const id=u.pathname.split('/').at(-2),body=JSON.parse(opts.body);window.__reviewWrites.push(body);
                            window.__reviewItems.find(a=>a.id===id).tags=body.tags;return json({tags:body.tags});
                        }
                        if(u.pathname.startsWith('/api/artifacts/')&&/^[0-9a-f]{64}$/.test(u.pathname.split('/')[3])&&(u.pathname.split('/').length===4||u.pathname.split('/')[4]==='content'))return Promise.resolve(new Response('Review preview text',{headers:{'Content-Type':'text/plain'}}));
                        return original(url,opts);
                    };return true;
                })()`);
                await ev(`window.__reviewItems[1].starred = true; true`); // the server's list says it (ListTeamArtifacts sets starred from the artifact_stars table, the same field the Artifacts tab reads): a starred review artifact comes with starred: true, not set by hand on a row (#9834, QA Reviewer 2)
                await ev(`localStorage.setItem('coral-inbox-needs-filters', JSON.stringify({ sort: 'oldest' }));window.switchNavTab('hub-inbox');true`); // read oldest first: with newest first a list over the page's 12 rows shows File 01 last, behind "more" (#11552)
                await ev(`import((window.__coralStatic||'/static/')+'inbox_tab.js').then(m=>m.selectInboxTab('needs')).then(()=>true)`);
                await waitFor(`!!(${row('Review file 01.txt')})`,'for-review artifact in Needs you',15000); await expand();
                assert.equal(await ev(`(${row('Review file 03.txt')}).querySelector('.nl-version')?.textContent`),'version 3','the Needs you row says which version it is, as a chip after the name');
                assert.equal(await ev(`!(${row('Review file 01.txt')}).querySelector('.nl-version')`),true,'a file with one version says nothing');
                assert.deepEqual(await ev(`window.__versionCalls`),[],'no row asks the server for its version: 13 files, 0 requests (#11890)');
                // #11998 (Beta pass 2): a message that only links a file is not a second item: the file shows once, as the file; a question with words of its own stays
                if(width===1280){
                    const hex3=(3).toString(16).padStart(64,'0'), before=await ev(`document.querySelectorAll('#group-table-view .nl-row').length`);
                    await ev(`window.__asks=[{board:'${team}',kind:'ask',id:81,asker:'Review Writer',text:'The design doc: coral://artifacts/${hex3}',at:new Date().toISOString()}];import((window.__coralStatic||'/static/')+'operator_asks.js').then(m=>m.refreshOperatorAsks(true)).then(()=>true)`);
                    await new Promise(r=>setTimeout(r,500)); // sleep-ok: the list redraws after the read
                    assert.equal(await ev(`document.querySelectorAll('#group-table-view .nl-row').length`),before,'a message that only links a file adds no second row: the file is the item');
                    assert.equal(await ev(`[...document.querySelectorAll('#group-table-view .nl-row')].filter(r=>/design doc: coral:/.test(r.textContent)).length`),0,'and no row shows the raw coral:// link');
                    await ev(`window.__asks=[{board:'${team}',kind:'ask',id:82,asker:'Review Writer',text:'Should we ship this on Friday or wait for the next release? Please read coral://artifacts/${hex3} first.',at:new Date().toISOString()}];import((window.__coralStatic||'/static/')+'operator_asks.js').then(m=>m.refreshOperatorAsks(true)).then(()=>true)`);
                    await new Promise(r=>setTimeout(r,500)); // sleep-ok: the list redraws after the read
                    assert.equal(await ev(`document.querySelectorAll('#group-table-view .nl-row').length`),before+1,'a question with words of its own that links the file is still a question');
                    await ev(`window.__asks=[];import((window.__coralStatic||'/static/')+'operator_asks.js').then(m=>m.refreshOperatorAsks(true)).then(()=>true)`);
                }
                assert.equal(await ev(`${rows}.length`),13,'the pinned Writer A file does not consume the ten-unstarred cap; all thirteen fit');
                assert.equal(await ev(`document.querySelectorAll('.inbox-review-more').length`),0,'a pinned file does not create false producer overflow');
                assert.equal(await ev(`document.getElementById('nav-tab-hub-inbox-badge').textContent`),'13','all pending artifacts count: the pill reads the real number, as the sidebar does (#20017)');
                assert.match(await ev(`document.getElementById('nav-tab-hub-inbox').getAttribute('aria-label')`),/^Inbox, 13 /,'and the tab\'s accessible name keeps the exact count');
                assert.ok(await ev(`document.documentElement.scrollWidth<=innerWidth+1`),'no horizontal overflow');
                if (width <= 390) { // a phone's row (#11414 item 1): the file's whole name is on the row, inside the screen; its decisions are the viewer's, so the row has no Approve button (the ledger, #22094); its one pill is Review, which opens the viewer (proposal #3, task #26221)
                    const g = await ev(`(() => { const tr = ${row('Review file 01.txt')}, r = tr.getBoundingClientRect(), t = tr.querySelector('.nl-file-open'), tb = t.getBoundingClientRect(), a = tr.querySelector('.nl-actions'); return { whole: t.scrollWidth <= t.clientWidth + 1 && tb.left >= 0 && tb.right <= innerWidth + 1, inside: r.left >= 0 && r.right <= innerWidth + 1, actions: !a || a.hidden || !a.getClientRects().length || (a.classList.contains('nl-review-only') && [...a.querySelectorAll('button')].every(b => b.classList.contains('nl-review-inline'))), name: t.textContent }; })()`);
                    assert.ok(g.whole && g.inside, `${width}: the whole file name is on the row, inside the screen: ${JSON.stringify(g)}`);
                    assert.ok(g.actions, `${width}: the row has no decision buttons of its own, they are in the viewer: ${JSON.stringify(g)}`);
                }
                if (width > 390) { // a list with the room (the ledger has no columns): its rows fit the pane and the file name is whole
                    const f = await ev(`(() => { const tr = ${row('Review file 01.txt')}, r = tr.getBoundingClientRect(), t = tr.querySelector('.nl-file-open'); return { whole: t.scrollWidth <= t.clientWidth + 1, inside: r.left >= 0 && r.right <= innerWidth + 1, noScroll: document.documentElement.scrollWidth <= innerWidth + 1 }; })()`);
                    assert.ok(f.whole && f.inside && f.noScroll, `${width}: the file name is whole and the row fits the pane: ` + JSON.stringify(f));
                    { const d = process.env.CORAL_SCREENSHOT_DIR; if (d) { fs.mkdirSync(d, { recursive: true }); fs.writeFileSync(path.join(d, `needs-review-${width}.png`), Buffer.from((await Page.captureScreenshot({ format: 'png' })).data, 'base64')); } }
                }
                assert.match(await ev(`document.querySelector('#group-table-view .nl-summary').textContent`),/13 items/,'the list says it holds all thirteen files, the pinned one once');
                { const n = await ev(`(() => { const r = ${row('Review file 01.txt')}, t = r.querySelector('.nl-file-open'); return { text: t.firstChild.textContent, label: r.getAttribute('aria-label'), save: r.querySelector('.nl-save-later')?.getAttribute('aria-label') }; })()`);
                  assert.equal(n.text, 'Review file 01.txt', 'the file name is the row\'s title in full'); assert.match(n.label, /^(Unread\. )?Document: Review file 01\.txt\. To review\. /, 'and the row\'s accessible name (the row library\'s "Document: <name>. To review. …", task #22474)');
                  if (width > 390) assert.equal(n.save, 'Save for later: Review file 01.txt', `${width}: Save for later stays a separate action on the row`);
                  else { // a phone folds a row's actions into its ⋯ (the row library, task #22474): Save for later is an item of that menu
                      const more = `(${row('Review file 01.txt')}).querySelector('.ir-more')`;
                      assert.equal(await ev(`(${more})?.getAttribute('aria-label')`), 'More actions: Review file 01.txt', `${width}: the row has its ⋯`);
                      await ev(`(${more}).click();true`);
                      await waitFor(`(m => m.getAttribute('aria-expanded') === 'true' && document.getElementById(m.getAttribute('aria-controls'))?.hidden === false)(${more})`, `${width}: the ⋯ opens its menu`, 4000);
                      const items = await ev(`[...document.getElementById((${more}).getAttribute('aria-controls')).querySelectorAll('[role^=menuitem]')].map(b => b.textContent.trim())`);
                      assert.ok(items.includes('Save for later'), `${width}: Save for later stays a separate action, in the row's ⋯: ` + JSON.stringify(items));
                      await ev(`(${more}).click();true`); await waitFor(`(${more}).getAttribute('aria-expanded') === 'false'`, `${width}: the menu closes`, 4000);
                  } }

                const dir=process.env.CORAL_SCREENSHOT_DIR||(process.env.RUNNER_TEMP&&path.join(process.env.RUNNER_TEMP,'out'));
                if(dir){fs.mkdirSync(dir,{recursive:true});for(const theme of ['light','dark']){await ev(`document.documentElement.setAttribute('data-theme','${theme}');true`);fs.writeFileSync(path.join(dir,`inbox-review-${width}-${theme}.png`),Buffer.from((await Page.captureScreenshot({format:'png'})).data,'base64'));}}
                await expand(); await ev(`(${row('Review file 01.txt')}).querySelector('.nl-file-open').click();true`);
                await waitFor(`document.body.textContent.includes('Review preview text')`,'artifact preview');
                assert.equal(await ev(`document.body.dataset.navTab`),'hub-inbox','preview keeps Inbox');
                // Close the shared viewer using its visible control, retaining the list.
                await ev(`document.querySelector('.artifact-viewer-close').click();true`);
                // the viewer's review bar: a pending review shows Approve and Request changes; the row's own buttons are the same two (no Mark reviewed any more)
                assert.equal(await ev(`(() => { const a = (${row('Review file 01.txt')}).querySelector('.nl-actions'); return !a || a.hidden || !a.getClientRects().length || (a.classList.contains('nl-review-only') && [...a.querySelectorAll('button')].every(b => b.classList.contains('nl-review-inline'))); /* its one pill is Review, which opens the viewer (task #26221) */ })()`),true,'a file row has no Approve or Request changes of its own: files open once and the decisions are the viewer\'s');
                if(width===1280){
                    await viewerOpen('Review file 01.txt'); // the prepared viewer: until it has opened, all but Close is hidden and the change request box cannot take the focus (task #24284)
                    assert.match(await ev(`document.querySelector('.artifact-review-state').textContent`),/Read, waiting for your decision/, 'the plan was opened once already: it is read and still waiting (#16670)');
                    await ev(`document.querySelector('.artifact-review-changes').click();true`);
                    // the form opens under the viewer's header, not as a box inside its row (walk 3 N21: it squeezed the name to 'RE…'), its buttons in one row with Send request the only filled one
                    const place = await ev(`(() => { const f = document.querySelector('.artifact-review-form'), h = document.querySelector('#artifact-viewer .artifact-viewer-header'), t = document.querySelector('#artifact-viewer .artifact-viewer-title'); const bs = [...f.querySelectorAll(':scope > button')].filter(b => b.getClientRects().length), tops = new Set(bs.map(b => Math.round(b.getBoundingClientRect().top))); return { inHeader: h.contains(f), below: f.getBoundingClientRect().top >= h.getBoundingClientRect().bottom - 1, title: Math.round(t.getBoundingClientRect().width), primaries: bs.filter(b => b.classList.contains('btn-primary')).length, rows: tops.size }; })()`);
                    assert.ok(!place.inHeader && place.below && place.title >= 100 && place.primaries === 1 && place.rows === 1, 'the change request form: ' + JSON.stringify(place));
                    await waitFor(`document.activeElement&&document.activeElement.id==='artifact-review-text'`,'the change request box has the focus',4000);
                    assert.equal(await ev(`document.querySelector('.artifact-review-form label').textContent`),'What should change?','the compose box does not guess the delivery recipient from the uploader');
                    await ev(`(()=>{const t=document.getElementById('artifact-review-text');t.value='Please add the totals row';const f=document.querySelector('.artifact-review-form');f.requestSubmit();f.requestSubmit();return true;})()`); // a second tap while the first request is on its way (a phone: Mobile Beta Tester)
                    await waitFor(`window.__decisions.some(d=>d.decision==='changes')`,'the change request was recorded',8000);
                    await waitFor(`window.__comments.length>=2`,'the change request is sent to the agent',8000); // sent after the decision is recorded (task #24284)
                    const sent=await ev(`window.__comments`);
                    assert.equal(sent[0].anchor.whole,true,'a comment on the whole document'); assert.match(sent[0].body,/Please add the totals row/); assert.deepEqual(sent[1].sent,['Writer A'],'sent to the agent that uploaded it');
                    await waitFor(`/Changes requested/.test(document.querySelector('.artifact-review-state').textContent)`,'the state says Changes requested',8000);
                    assert.equal(await ev(`document.querySelector('.artifact-review-form').hidden`),true,'the request form is closed after it was sent: it does not stay open under Changes requested');
                    assert.equal(await ev(`document.querySelector('.artifact-review-approve').textContent`),'Approve anyway','after Changes requested Approve says it approves this version as it is (#11861)');
                    assert.match(await ev(`document.querySelector('.artifact-review-state').textContent`),/waiting for a new version from .*Approving now approves this version as it is/,'and the state says what is waited for');
                    assert.equal(await ev(`window.__decisions.filter(d=>d.decision==='changes').length`),1,'two taps sent one request');
                    assert.equal(await ev(`window.__comments.filter(c=>c.body).length`),1,'and made one comment');
                    // #13916: Request changes keeps the document visible, waiting on the agent and uncounted; a new version returns it to active review.
                    const needsCount = () => ev(`parseInt(document.querySelector('#inbox-nav-list .view-list-item[data-key="needs"] .view-list-count')?.textContent || '0', 10)`);
                    await ev(`document.querySelector('[data-needs-tab="agent"]').click(); true`); // the sent-back file is on Waiting on an agent (#19904)
                    const sentBack = name => `[...document.querySelectorAll('#group-table-view tr, #group-table-view .nl-row')].some(r => r.textContent.includes(${JSON.stringify(name)}) && /Sent back|Waiting on/.test(r.textContent))`; await waitFor(sentBack('Review file 01.txt'),'after Request changes the file remains visible on Waiting on an agent',8000); // the tab's own list, whichever it draws
                    // #11860 (Beta #8): the viewer reloads itself after the request, and that reload is not a new opening: the file is not marked read again
                    await require('./helpers/wait').settle(ev, 400, 300);
                    assert.equal(await ev(`window.__reviewItems.find(a=>a.id==='${(1).toString(16).padStart(64,'0')}').tags.includes('read')`),false,'Request changes leaves the file unread: the viewer reloading does not read it again: ' + await ev(`JSON.stringify(window.__reviewWrites)`));
                    const gone = await needsCount();
                    await ev(`document.querySelector('.artifact-viewer-close').click();true`);
                    await ev(`(() => { const v1 = window.__reviewItems.find(a=>a.id==='${(1).toString(16).padStart(64,'0')}'); window.__reviewItems.push({ ...v1, id: (0x62).toString(16).padStart(64,'0'), uri: 'coral://artifacts/' + (0x62).toString(16).padStart(64,'0'), tags: ['for review','internal'], created_at: new Date(Date.parse(v1.created_at) + 1000).toISOString() }); return import((window.__coralStatic||'/static/')+'inbox_reviews.js').then(m => m.refreshReviews(true)).then(() => true); })()`);
                    await ev(`document.querySelector('[data-needs-tab="you"]').click(); true`);
                    await waitFor(`!!(${row('Review file 01.txt')})`,'the agent\'s next version comes back as a new Needs you item',8000);
                    assert.equal(await ev(`!!(${row('Review file 01.txt')}).querySelector('.nl-new')`),true,'the new version is unread');
                    assert.equal(await needsCount(),gone + 1,'and counted: the Needs you number goes up by one');
                }
                await viewerOpen('Review file 01.txt'); await ev(`window.__reviewFail=true;document.querySelector('.artifact-review-approve').click();${YES}`); // Approve is the viewer's
                await waitFor(`document.body.textContent.includes('Review save failed')`,'failed save is visible');
                assert.ok(await ev(`!!(${row('Review file 01.txt')})`),'failed save keeps row');
                await ev(`document.querySelector('.artifact-viewer-close')?.click();true`);
                if(width===1280){ // #20240, the Operator: a button that moves a file to Waiting on an agent (no automatic move when a comment is sent); nobody is told, and it comes back when the agent sends an update
                    const wid=(2).toString(16).padStart(64,'0');
                    await ev(`window.__reviewFail=false;import((window.__coralStatic||'/static/')+'artifact_viewer.js').then(m=>m.openArtifactViewer('${wid}',{filename:'Review file 02.txt',board:'${team}',server:undefined}));true`);
                    await waitFor(`!!document.querySelector('.artifact-review-wait') && !document.querySelector('.artifact-review-wait').hidden && !document.querySelector('.artifact-review-approve').hidden`,'a pending file offers Wait for agent',8000);
                    await ev(`document.querySelector('.artifact-viewer-more').click();true`);
                    await ev(`document.querySelector('.artifact-review-wait').click();true`);
                    await waitFor(`window.__decisions.some(d=>d.decision==='changes'&&d.id==='${wid}')`,'Wait for agent records the file as waiting on the agent',5000);
                    assert.deepEqual(await ev(`window.__decisions.filter(d=>d.id==='${wid}').map(d=>[d.decision,d.note||''])`),[['changes','']],'one decision, with no words: nobody is sent a message');
                    await waitFor(`document.querySelector('.artifact-review-wait').hidden`,'a file that is waiting offers no second Wait for agent',5000);
                    await ev(`document.querySelector('.artifact-viewer-close').click();window.__reviewItems.forEach(a=>{if(a.id==='${wid}')a.tags=a.tags.filter(t=>t!=='changes requested')});true`);
                }
                await viewerOpen('Review file 01.txt'); await ev(`window.__reviewFail=false;document.querySelector('.artifact-review-approve').click();${YES}`);
                await waitFor(`!(${row('Review file 01.txt')})`,'approved row removed');
                if(width===1280){ // Mobile Beta Tester (live): the approved artifact's viewer says Approved with the time (it showed only the tag chip)
                    await ev(`import((window.__coralStatic||'/static/')+'artifact_viewer.js').then(m=>m.openArtifactViewer('${(0x62).toString(16).padStart(64,'0')}',{filename:'Review file 01.txt',board:'${team}',server:undefined}));true`);
                    await waitFor(`/^Approved .+/.test(document.querySelector('.artifact-review-state')?.textContent||'')`,'the viewer of an approved artifact says Approved with its time',8000);
                    assert.equal(await ev(`document.querySelector('.artifact-review-approve').hidden&&document.querySelector('.artifact-review-changes').hidden`),true,'and offers no Approve');
                    await ev(`document.querySelector('.artifact-viewer-close').click();true`);
                    // the same for the newest of two versions (Mobile Beta Tester, live: the head of a two-version artifact had the versions bar and no approval line)
                    await ev(`window.__twoVersions=true;import((window.__coralStatic||'/static/')+'artifact_viewer.js').then(m=>m.openArtifactViewer('${(0x62).toString(16).padStart(64,'0')}',{filename:'Review file 01.txt',board:'${team}',server:undefined}));true`);
                    await waitFor(`!!document.querySelector('.artifact-viewer .av-compare, .artifact-viewer .av-current')`,'the versions bar of a two-version artifact',8000);
                    await new Promise(r=>setTimeout(r,800)); // sleep-ok: the version bar's own reload settles
                    assert.equal(await ev(`document.querySelector('.artifact-viewer-title').textContent`),'Review file 01.txt · version 2','the viewer title adds the version after the name (#11890)');
                    await waitFor(`/^Approved .+/.test(document.querySelector('.artifact-review-state')?.textContent||'')`,'the head of a two-version approved artifact says Approved with its time',8000);
                    const vis = await ev(`(() => { const b = document.querySelector('.artifact-review-state'), r = b.getBoundingClientRect(), cs = getComputedStyle(b); return { h: Math.round(r.height), w: Math.round(r.width), display: cs.display, hidden: b.hidden, parent: b.parentElement.className, prev: b.previousElementSibling?.className, next: b.nextElementSibling?.className }; })()`);
                    assert.ok(vis.h > 0 && vis.w > 0 && vis.display !== 'none', 'the review status of a two-version artifact is on the header row (#12223): ' + JSON.stringify(vis));
                    await ev(`document.querySelector('.artifact-viewer-close').click();window.__twoVersions=false;true`);
                }
                assert.deepEqual(await ev(`window.__decisions.filter(d=>d.decision==='approve').map(d=>d.id)`),[width===1280?(0x62).toString(16).padStart(64,'0'):(1).toString(16).padStart(64,'0')],'one approve was sent: the failed press and the second one are not two');
                assert.equal(await ev(`document.getElementById('nav-tab-hub-inbox-badge').textContent`),'12');
                assert.match(await ev(`document.getElementById('nav-tab-hub-inbox').getAttribute('aria-label')`),/^Inbox, 12 /,'twelve left: the pill and the name both say 12');
                assert.ok(await ev(`!!(${row('Review file 11.txt')})`),'overflow promotes next artifact');
                assert.match(await ev(`document.querySelector('#group-table-view .nl-summary').textContent`),/12 items/,'the list and the badge agree after review');
                if(width===1280){
                    // #11888: Approve with a note, from the row's More menu: a dialog with one short note; the approval goes out once with the note, the row leaves Needs you
                    await viewerOpen('Review file 02.txt'); await ev(`document.querySelector('.artifact-viewer-more').click();true`); // Approve with a note is in the viewer's menu, beside Approve
                    await waitFor(`!!document.querySelector('.artifact-review-note')`,'the viewer offers Approve with a note',4000);
                    await ev(`document.querySelector('.artifact-review-note').click();true`);
                    await waitFor(`!!document.querySelector('.artifact-review-form:not([hidden]) #artifact-review-text')`,'the viewer opens its comment box',4000); // the viewer's own comment box, not the old row dialog
                    await ev(`window.__decisions.length=0;(()=>{const t=document.querySelector('#artifact-review-text');t.value='Almost: fix the heading, no need to show me again.';t.dispatchEvent(new Event('input',{bubbles:true}));document.querySelector('.artifact-review-approve-note').click();return true;})()`);
                    await waitFor(`window.__decisions.some(d=>d.decision==='approve')`,'the approval with the note was sent',8000);
                    assert.deepEqual(await ev(`window.__decisions`),[{id:(2).toString(16).padStart(64,'0'),decision:'approve',note:'Almost: fix the heading, no need to show me again.'}],'one approval, carrying the note');
                    await waitFor(`!(${row('Review file 02.txt')})`,'the approved row leaves Needs you');
                    assert.ok(await ev(`!document.querySelector('dialog.inbox-approve-note-dialog')`),'and no row dialog is left open');
                    // #15284 (walk 16 H2): the viewer's Refuse is a final no with a confirm; the toast says it was sent to the agent
                    await expand(); await ev(`(${row('Review file 03.txt')}).querySelector('.nl-file-open').click();true`);
                    await waitFor(`!!document.querySelector('.artifact-review-refuse:not([hidden])')`,'a pending review offers Refuse',8000);
                    await ev(`document.querySelector('.artifact-review-refuse').click();true`);
                    await waitFor(`!!document.querySelector('dialog.inbox-deny-dialog')`,'Refuse asks first',8000);
                    assert.match(await ev(`document.querySelector('dialog.inbox-deny-dialog h2').textContent`),/^Refuse Review file 03\.txt\?$/,'the confirm names the file');
                    assert.equal(await ev(`window.__decisions.some(d=>d.decision==='deny')`),false,'nothing is sent before the confirm');
                    await ev(`document.querySelector('.inbox-deny-confirm').click();true`);
                    await waitFor(`window.__decisions.some(d=>d.decision==='deny')`,'the refusal was recorded',8000);
                    await waitFor(`[...document.querySelectorAll('.toast .toast-message')].some(t=>/Refused Review file 03\.txt\. Sent to Writer\./.test(t.textContent))`,'the toast says Sent to the agent',8000);
                    await ev(`document.querySelector('.artifact-viewer-close').click();true`);
                }
                if(dir){for(const theme of ['light','dark']){await ev(`document.documentElement.setAttribute('data-theme','${theme}');true`);fs.writeFileSync(path.join(dir,`inbox-reviewed-${width}-${theme}.png`),Buffer.from((await Page.captureScreenshot({format:'png'})).data,'base64'));}}
                console.log('PASS review artifacts '+width);
            } catch(error){failures.push(width+': '+error.message);console.error(failures.at(-1));}
        }
        assert.equal(failures.length,0,failures.join('\n'));
    } finally {await removeBoards(ev,[team]).catch(()=>{});await client.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
