// task #26902: a document review (Needs you) has a Comments button that hides the column and shows it again, remembers the choice, and a selected passage brings the column back; the Operator had no way to hide it.
const assert = require('node:assert/strict');
const {connect} = require('./agent_view_harness');
const {coralReady, framesJs} = require('./helpers/wait');
const {BASE} = require('./test_base');
const HEX='d'.repeat(64), OTHER='e'.repeat(64);
(async()=>{
 const {client,Page,Emulation,ev,waitFor,PRELOAD,install}=await connect();
 const {Input}=client, S=`(window.__coralStatic || '/static/')`;
 const shot=require('./helpers/scene_shots')(Page,'review-comments-hide');
    const fixture = `(() => {
        const real = fetch;
        window.__reviewRow = { id: '${HEX}', uri: 'coral://artifacts/${HEX}', name: 'Release plan', media_type: 'text/markdown', available: true, tags: ['for review'], team: 'draft-test', board_id: 'draft-test', produced_by: 'Frontend Dev', version: 2, created_at: new Date().toISOString() }; window.__drafts = []; window.__revision = 0; window.__writes = []; window.__batches = []; window.__unknown = false; window.__refuse = false; window.__seen = {}; window.__published = []; window.__decisions = []; window.__decisionReplay = null; window.__loseDecision = false;
        const json = (data, status = 200) => Promise.resolve(new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } }));
        window.fetch = (u, options = {}) => {
            const url = new URL(String(u), location.href), method = options.method || 'GET';
            if (url.pathname.endsWith('/comment-images')) return json({hex:'f'.repeat(64),name:'review.png',content_type:'image/png'});
            if (url.pathname === '/api/artifacts/' + 'f'.repeat(64)) return Promise.resolve(new Response(Uint8Array.from(atob(window.__png), c => c.charCodeAt(0)), {headers:{'Content-Type':'image/png'}}));
            const body = options.body ? JSON.parse(options.body) : {};
            if (url.pathname.endsWith('/tags') && method === 'PUT') { window.__reviewRow.tags = body.tags; return json({tags:body.tags}); }
            if (url.pathname === '/api/team-artifacts' && window.__reviewRow) return json(window.__reviewFixturePage(u, location.href, { 'draft-test': [{ ...window.__reviewRow, draft_count: window.__drafts.length }] }));
            if (url.pathname.endsWith('/review') && method === 'POST') {
                if (window.__decisionReplay) return json(window.__decisionReplay);
                window.__decisions.push(body); window.__drafts = []; window.__revision++;
                if (window.__loseDecision) { window.__loseDecision = false; window.__decisionReplay = { status: 'sent', request_id: body.send_drafts.request_id, replayed: true }; return Promise.reject(new TypeError('Decision response lost')); }
                return json({ state: body.decision === 'approve' ? 'approved' : 'changes', changed: true, tags: ['approved'], review: { state: body.decision === 'approve' ? 'approved' : 'changes' }, delivered: true, to: 'Builder', drafts_sent: true, batch: { status: window.__batchStatus || 'sent' } });
            }
            if (url.pathname.includes('/review-drafts')) {
                if (method === 'GET' && window.__draftsStatus) return json({ error: 'refused', message: 'refused' }, window.__draftsStatus); // a Hub without the route (404), a person who may not keep drafts (403)
                if (method === 'GET') return json({ drafts: url.pathname.includes('${OTHER}') ? [] : window.__drafts, revision: window.__revision, count: url.pathname.includes('${OTHER}') ? 0 : window.__drafts.length, drafts_supported: true, can_write: window.__writeAllowed !== false, can_send: window.__sendAllowed !== false, reason: window.__reason || '', targets: window.__targets || ['Builder'] });
                window.__writes.push({ url: url.pathname, method, body });
                if (url.pathname.endsWith('/send')) {
                    if (window.__refuse) return json({ code: window.__refuseCode || 'not_delivered', error: window.__refuseWords || 'Agent unavailable. Drafts kept.' }, 409);
                    if (window.__seen[body.request_id]) return json({ ...window.__seen[body.request_id], replayed: true });
                    if (body.revision !== window.__revision) return json({ code: 'stale_revision', error: 'Drafts changed. Reload before sending.' }, 409);
                    window.__batches.push(window.__drafts.map(d => ({ ...d })));
                    window.__published.push(...window.__drafts.map(d => ({ ...d, author: { kind: 'owner', subject: 'Operator' }, created_at: new Date().toISOString(), can: {} })));
                    window.__drafts = []; window.__revision++;
                    const result = { ok: true, status: 'sent', revision: window.__revision, remaining_count: 0 };
                    window.__seen[body.request_id] = result;
                    if (window.__unknown) { window.__unknown = false; return Promise.reject(new TypeError('Connection lost after delivery')); }
                    return json(result);
                }
                if (method === 'POST') { window.__drafts.push({ ...body, id: window.__revision + 1, source: 'owner' }); window.__revision++; return json({ draft: window.__drafts.at(-1), revision: window.__revision, count: window.__drafts.length }, 201); }
                const id = Number(url.pathname.split('/').at(-1));
                if (method === 'PATCH') window.__drafts = window.__drafts.map(d => d.id === id ? { ...d, body: body.body } : d);
                if (method === 'DELETE') window.__drafts = window.__drafts.filter(d => d.id !== id);
                window.__revision++; return json({ ok: true, revision: window.__revision });
            }
            if (url.pathname.includes('/api/artifacts/') && url.pathname.includes('/comments')) {
                if (method !== 'GET') { window.__writes.push({ url: url.pathname, method, body }); return json({ error: 'Published writes forbidden in draft fixture' }, 500); }
                return json({ comments: window.__published, locked: false, you: { kind: 'owner', name: 'Operator', can_comment: true, can_lock: true }, limits: { body: 8192 } });
            }
            if (url.pathname === '/api/artifacts/${HEX}' || url.pathname === '/api/artifacts/${OTHER}') return Promise.resolve(new Response('# Release plan\\n\\nVersion 2 · Frontend Dev\\n\\n## Before launch\\n\\nAssign an owner before launch. Confirm that the team can roll back the release.\\n\\n## Rollout\\n\\nMonitor the rollout. Pause if the error rate rises and confirm the review is finished.', { headers: { 'Content-Type': 'text/markdown' } }));
            return real(u, options);
        }; return true;
    })()`;

 const frames=()=>ev(framesJs(4));
 const width=()=>ev(`Math.round(document.querySelector('.artifact-viewer .ac-panel').getBoundingClientRect().width)`);
 const open=async w=>{
  await Emulation.setDeviceMetricsOverride({width:w,height:800,deviceScaleFactor:1,mobile:w===390});
  await Emulation.setTouchEmulationEnabled({enabled:w===390});
  await Page.navigate({url:BASE+'/'});await Page.loadEventFired();await install();await coralReady(ev);await ev(fixture);
  await ev(`import(${S}+'artifact_viewer.js').then(m=>m.openArtifactViewer('${HEX}',{filename:'Release plan',board:'draft-test'}))`);
  await waitFor(`!!document.querySelector('.artifact-viewer[data-document-review] .ac-panel')`,'review panel');await waitFor(`!!document.querySelector('.artifact-viewer[data-document-review] .ac-toggle')`,'Comments button');await frames();
 };

 const panelShown=()=>ev(`(()=>{const p=document.querySelector('.artifact-viewer .ac-panel');return !!p&&!p.hidden&&getComputedStyle(p).display!=='none'&&p.getClientRects().length>0;})()`);
 const docWidth=()=>ev(`Math.round(document.querySelector('.artifact-viewer-body').getBoundingClientRect().width)`);
 const toggle=()=>ev(`(()=>{const t=document.querySelector('.artifact-viewer .ac-toggle');if(!t)return null;const r=t.getBoundingClientRect();return{shown:!!t.getClientRects().length&&getComputedStyle(t).visibility!=='hidden',expanded:t.getAttribute('aria-expanded'),w:Math.round(r.width),h:Math.round(r.height),inView:r.left>=0&&r.right<=innerWidth&&r.top>=0,text:t.textContent};})()`);
 const problems=[];
 const check=(ok,words)=>{if(!ok)problems.push(words);};
 try{
  await Page.enable();await Page.addScriptToEvaluateOnNewDocument({source:PRELOAD});await Emulation.setTimezoneOverride({timezoneId:'UTC'});
  for(const w of [1280,390]){
   await open(w);await ev(`localStorage.clear();true`);await open(w);
   const at=w+': ';
   let t=await toggle();
   check(t&&t.shown&&t.inView,at+'the review header has a visible Comments button: '+JSON.stringify(t));
   const icon=await ev(`(()=>{const t=document.querySelector('.artifact-viewer .ac-toggle'),b=getComputedStyle(t,'::before');return{size:t.textContent,bubble:b.content!=='none'&&(b.maskImage||b.webkitMaskImage||'').includes('svg'),name:t.getAttribute('aria-label')}})()`);
   check(icon.size===''&&icon.bubble&&/^(Hide|Show) comments/.test(icon.name),at+'the button is the message icon, named Hide/Show comments for a screen reader: '+JSON.stringify(icon));
   await Emulation.setEmulatedMedia({features:[{name:'forced-colors',value:'active'}]});await frames();
   const forced=await ev(`(()=>{const t=document.querySelector('.artifact-viewer .ac-toggle'),i=getComputedStyle(t,'::before').backgroundColor,b=getComputedStyle(t).backgroundColor;return{icon:i,button:b}})()`);
   await Emulation.setEmulatedMedia({features:[{name:'forced-colors',value:'none'}]});await frames();
   check(forced.icon!==forced.button&&forced.icon!=='rgba(0, 0, 0, 0)',at+'in forced colours the icon is drawn in a system text colour, not the button\'s own colour: '+JSON.stringify(forced));
   if(w===390)check(t&&t.h>=44,at+'the button is a 44 px target: '+JSON.stringify(t));
   if(w===1280){
    check(await panelShown(),at+'the comments column starts shown');
    const full=await docWidth();await shot('before-1280');
    await ev(`document.querySelector('.artifact-viewer .ac-toggle').click();true`);await frames();
    check(!(await panelShown()),at+'Comments hides the column');
    t=await toggle();check(t&&t.expanded==='false',at+'the button says it is shut: '+JSON.stringify(t));
    const wide=await docWidth();check(wide>full*1.4,at+`the document takes the width: ${full} -> ${wide}`);await shot('hidden-1280');
    // the choice is remembered: the viewer opens with the column hidden
    await open(w);check(!(await panelShown()),at+'a reopened review keeps the column hidden');
    // a selected passage brings it back
    await ev(`(() => { const p = [...document.querySelectorAll('.artifact-viewer-body p')].find(p => p.textContent.startsWith('Assign an owner')); const r = document.createRange(); r.setStart(p.firstChild, 0); r.setEnd(p.firstChild, 29); const s = getSelection(); s.removeAllRanges(); s.addRange(r); document.dispatchEvent(new Event('selectionchange')); document.querySelector('.artifact-viewer-body').dispatchEvent(new MouseEvent('mouseup', { bubbles: true })); return true; })()`);
    await waitFor(`!!document.querySelector('.ac-selbtn:not([hidden])')`,'the add-comment button');
    await ev(`document.querySelector('.ac-selbtn').click();true`);await frames();
    check(await panelShown(),at+'selecting a passage to comment brings the column back');
    // Show: the button brings it back with the focus in it
    await ev(`document.querySelector('.artifact-viewer .ac-toggle').click();true`);await frames();
    await open(w);check(!(await panelShown()),at+'hidden again and remembered across a reopen');
    await ev(`document.querySelector('.artifact-viewer .ac-toggle').click();true`);await frames();
    check(await panelShown(),at+'Comments shows the column again');
    check(await ev(`document.querySelector('.artifact-viewer .ac-panel').contains(document.activeElement)`),at+'the focus is in the comments after Show');
    t=await toggle();check(t&&t.expanded==='true',at+'the button says it is open: '+JSON.stringify(t));
    // the column is live when shown: the whole-document comment box takes typing
    check(await ev(`!document.querySelector('.artifact-viewer .ac-panel').inert`),at+'the shown column is not inert');
   }else{
    const state=()=>ev(`document.querySelector('.artifact-viewer .ac-panel').classList.contains('ac-sheet-open')`);
    const was=await state();
    await ev(`document.querySelector('.artifact-viewer .ac-toggle').click();true`);await frames();
    const now=await state();await shot('phone-toggled-390');
    await ev(`document.querySelector('.artifact-viewer .ac-toggle').click();true`);await frames();
    check(was!==now&&(await state())===was,at+`the button opens and shuts the comments: ${was} -> ${now} -> ${await state()}`);
    check(await ev(`document.documentElement.scrollWidth<=innerWidth+1`),at+'no phone horizontal overflow');
   }
  }
  assert.deepEqual(problems,[]);
  console.log('PASS the review dialog hides and shows its Comments column, remembers it, and reopens it when a passage is picked');
 }finally{await client.close();}
})().catch(e=>{console.error(e);process.exit(1);});
