// #21777: compact review header, inline delivery errors and accessible comment icons.
const assert = require('node:assert/strict');
const {connect} = require('./agent_view_harness');
const {coralReady, framesJs} = require('./helpers/wait');
const {BASE} = require('./test_base');
const HEX='d'.repeat(64), OTHER='e'.repeat(64);
(async()=>{
 const {client,Page,Emulation,ev,waitFor,PRELOAD,install}=await connect();
 const {Input}=client, S=`(window.__coralStatic || '/static/')`;
 const shot=require('./helpers/scene_shots')(Page,'review-header-actions');
 const click=async selector=>{
  const p=await ev(`(()=>{const e=document.querySelector(${JSON.stringify(selector)}); if(!e)throw Error('Missing '+${JSON.stringify(selector)});e.scrollIntoView({block:'center'});const r=e.getBoundingClientRect(),x=r.x+r.width/2,y=r.y+r.height/2,h=document.elementFromPoint(x,y);return{x,y,ok:h===e||e.contains(h)};})()`);
  assert.ok(p.ok,selector+' is reachable');
  await Input.dispatchMouseEvent({type:'mousePressed',x:p.x,y:p.y,button:'left',clickCount:1});
  await Input.dispatchMouseEvent({type:'mouseReleased',x:p.x,y:p.y,button:'left',clickCount:1});
 };
    const fixture = `(() => {
        const real = fetch;
        window.__reviewRow = { id: '${HEX}', uri: 'coral://artifacts/${HEX}', name: 'Release plan', media_type: 'text/markdown', available: true, tags: ['for review'], team: 'draft-test', board_id: 'draft-test', produced_by: 'Frontend Dev', version: 2, created_at: new Date().toISOString() }; window.__drafts = []; window.__revision = 0; window.__writes = []; window.__batches = []; window.__unknown = false; window.__refuse = false; window.__seen = {}; window.__published = []; window.__decisions = []; window.__decisionReplay = null; window.__loseDecision = false;
        const json = (data, status = 200) => Promise.resolve(new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } }));
        window.fetch = (u, options = {}) => {
            const url = new URL(String(u), location.href), method = options.method || 'GET';
            if (url.pathname.endsWith('/reveal')) return json({local_operator:true,finder:true});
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

 const toolbar=async width=>{
  await waitFor(`!document.querySelector('#artifact-viewer').hasAttribute('aria-busy') && !document.querySelector('.artifact-viewer-sharewrap').hidden`, 'toolbar prepared');
  await ev(framesJs(3));
  const shape=await ev(`(()=>{const d=document.querySelector('#artifact-viewer'),head=d.querySelector('.artifact-viewer-header'),foot=d.querySelector('.artifact-viewer-foot');const sels=['.artifact-review-changes','.artifact-review-approve','.artifact-viewer-details','.artifact-viewer-share','.artifact-viewer-fullscreen','.ac-toggle','.artifact-viewer-more','.artifact-viewer-close'];return sels.map(s=>{const b=d.querySelector(s),r=b.getBoundingClientRect(),f=getComputedStyle(b);return{label:b.textContent.trim(),tip:b.title,nearTitle:b.closest('.artifact-viewer-titlewrap')?.contains(d.querySelector('.artifact-viewer-title'))||false,font:[f.fontFamily,f.fontSize,f.fontWeight,f.lineHeight],s,head:head.contains(b),foot:foot.contains(b),x:r.x,y:r.y,w:r.width,h:r.height,name:b.getAttribute('aria-label'),svg:!!b.querySelector('svg')};});})()`);
  const by=s=>shape.find(b=>b.s===s),close=by('.artifact-viewer-close');
  const visible=shape.filter(b=>b.w>0&&b.h>0);
  assert.ok(Math.max(...visible.map(b=>b.h))-Math.min(...visible.map(b=>b.h))<1,'all toolbar controls have one height: '+JSON.stringify(shape));
  assert.equal(new Set(visible.map(b=>JSON.stringify(b.font))).size,1,'all toolbar controls use one font family, size, weight and line height: '+JSON.stringify(shape));
  assert.ok(close.head&&close.svg&&close.name==='Close','one accessible X closes from the header: '+JSON.stringify(shape));
  assert.equal(await ev(`document.querySelectorAll('#artifact-viewer .artifact-review-close').length`),0,'no duplicate desktop Close');
  const details=by('.artifact-viewer-details');
  assert.ok(details.nearTitle&&details.svg&&details.label===''&&details.name==='Details'&&details.tip==='Details','Details is an icon beside the filename with its accessible name: '+JSON.stringify(shape));
  assert.ok(await ev(`(()=>{const a=document.querySelector('.artifact-viewer-title').getBoundingClientRect(),b=document.querySelector('.artifact-viewer-details').getBoundingClientRect();return b.left>=a.right-1&&b.left-a.right<=8&&Math.abs((a.top+a.bottom-b.top-b.bottom)/2)<2;})()`),'Details stays immediately to the right of the filename');
  const order=width===390?['.artifact-viewer-details','.artifact-viewer-share','.ac-toggle','.artifact-viewer-more','.artifact-viewer-close']:['.artifact-review-changes','.artifact-review-approve','.artifact-viewer-fullscreen','.artifact-viewer-share','.ac-toggle','.artifact-viewer-more','.artifact-viewer-close']; // ⋯ right of Share (task #24683)
  assert.ok(order.every((s,i)=>{const b=by(s);return b.w>0&&(!i||b.x>=by(order[i-1]).x+by(order[i-1]).w-1)&&Math.abs(b.y-by(order[0]).y)<2;}),'approved toolbar order stays on one row: '+JSON.stringify(shape));
  const domOrder=await ev(`(()=>{const d=document.querySelector('#artifact-viewer');return ${JSON.stringify(order)}.map(s=>d.querySelector(s)).every((e,i,a)=>!i||!!(a[i-1].compareDocumentPosition(e)&Node.DOCUMENT_POSITION_FOLLOWING));})()`);
  assert.ok(domOrder,width+': Tab meets the toolbar in the order it is drawn, Share before Comments (task #26961): '+JSON.stringify(order));
  await ev(`document.querySelector('#artifact-viewer .artifact-viewer-share').focus();true`);
  await Input.dispatchKeyEvent({type:'keyDown',key:'Tab',code:'Tab',windowsVirtualKeyCode:9});await Input.dispatchKeyEvent({type:'keyUp',key:'Tab',code:'Tab',windowsVirtualKeyCode:9});
  assert.ok(await ev(`document.activeElement===document.querySelector('#artifact-viewer .ac-toggle')`),width+': Tab from Share goes to Comments, the next control drawn (task #26961): '+await ev(`document.activeElement.className`));
  if(width===390){assert.ok(shape.slice(0,2).every(b=>b.foot&&b.h>=44),'phone decisions stay in bottom bar');assert.ok(by('.artifact-review-changes').x<by('.artifact-review-approve').x,'Approve is on the right');assert.ok(order.every(s=>by(s).w>=44&&by(s).h>=44),'phone top controls have 44px targets');}
  if(width===390){assert.equal(by('.artifact-viewer-fullscreen').w,0,'a phone review has no expand icon: it is already the whole screen (task #26945)');return;}
  assert.ok(by('.artifact-viewer-fullscreen').svg,'Full screen uses a drawn icon');
  await click('.artifact-viewer-fullscreen');await ev(framesJs(3));
  assert.equal(await ev(`document.querySelector('.artifact-viewer-fullscreen').getAttribute('aria-label')`),'Exit full screen');
  await waitFor(`getComputedStyle(document.querySelector('.artifact-viewer-fullscreen')).backgroundColor==='rgba(0, 0, 0, 0)'`, 'pressed fullscreen settles without fill');
  assert.equal(await ev(`getComputedStyle(document.querySelector('.artifact-viewer-fullscreen')).backgroundColor`),'rgba(0, 0, 0, 0)','pressed Full screen has no blue fill');
  assert.deepEqual(await ev(`(()=>{const f=getComputedStyle(document.querySelector('.artifact-viewer-fullscreen'));return [f.fontFamily,f.fontSize,f.fontWeight,f.lineHeight]})()`),by('.artifact-viewer-fullscreen').font,'pressed fullscreen keeps the common toolbar font');
  await shot('toolbar-fullscreen-'+width);
  await click('.artifact-viewer-fullscreen');await ev(framesJs(3));await shot('toolbar-'+width);
 };
 const open=async width=>{
  await Emulation.setDeviceMetricsOverride({width,height:width===390?844:800,deviceScaleFactor:1,mobile:width===390});
  await Emulation.setTouchEmulationEnabled({enabled:width===390});
  await Page.navigate({url:BASE+'/'});await Page.loadEventFired();await install();await coralReady(ev);await ev(fixture);
  await ev(`import(${S}+'artifact_viewer.js').then(m=>m.openArtifactViewer('${HEX}',{filename:'agent-info.html',mediaType:'text/markdown',from:'Frontend Dev',board:'draft-test'}))`);
  await waitFor(`document.querySelector('#artifact-viewer').hasAttribute('data-document-review') && !document.querySelector('#artifact-viewer').dataset.contentPending`, 'document review ready');
  await toolbar(width); // capture the actual empty-draft review before testing delivery failures
  await ev(`window.__drafts=[{id:1,body:'Name the rollback owner before launch.',anchor:{whole:true},source:'owner',images:[]}];window.__revision=1;window.__refuse=true;true`);
  await ev(`import(${S}+'artifact_viewer.js').then(m=>m.openArtifactViewer('${HEX}',{filename:'agent-info.html',mediaType:'text/markdown',from:'Frontend Dev',board:'draft-test',switched:true}))`);
  await waitFor(`!!document.querySelector('.ac-draft-card') && !document.querySelector('.ac-draft-bar button.btn-primary')?.disabled`,'review ready'); if(await ev(`innerWidth<768`)){await waitFor(`!!document.querySelector('#artifact-viewer .ac-toggle')`,'Comments entry');await ev(`(()=>{const p=document.querySelector('#artifact-viewer .ac-panel');if(p.inert||!p.getBoundingClientRect().width)document.querySelector('#artifact-viewer .ac-toggle').click();return true})()`);await waitFor(`(()=>{const p=document.querySelector('#artifact-viewer .ac-panel'),r=p.getBoundingClientRect();return r.width>0&&r.height>0&&!p.inert})()`,'the phone Comments pane is open (the viewer phone layout, task #23425)');await ev(framesJs(12));}await ev(framesJs(3));
 };
 try{
  await Page.enable();await Page.addScriptToEvaluateOnNewDocument({source:PRELOAD});await Emulation.setTimezoneOverride({timezoneId:'UTC'});
  const results=[];
  for(const width of [1280,390]){
   await open(width);await ev(`document.querySelector('.ac-draft-card').scrollIntoView({block:'nearest'});true`);await shot('composer-'+width);
   await click('.ac-draft-bar button.btn-primary');
   await waitFor(`document.querySelector('.ac-error:not([hidden])')?.textContent.includes('Agent unavailable')`,'inline send failure');
   await ev(`document.querySelector('.ac-error:not([hidden])').scrollIntoView({block:'center'});true`);await ev(framesJs(3));await shot('failed-'+width);
   results.push(await ev(`(()=>{const r=s=>document.querySelector(s).getBoundingClientRect(),close=r('.artifact-viewer-close'),changes=r('.artifact-review-changes'),approve=r('.artifact-review-approve'),title=r('.artifact-viewer-title'),more=r('.artifact-viewer-more'),buttons=[...document.querySelectorAll('.ac-draft-card .ac-comment-icon')];return {width:innerWidth,geo:JSON.stringify({title:[title.top,title.bottom,title.left,title.right],more:[more.top,more.bottom,more.left,more.right],fs:(f=>f&&[f.top,f.bottom,f.left,f.right])(document.querySelector('.artifact-viewer-fullscreen')?.getBoundingClientRect())}),titleWidth:title.width,headerAligned:Math.abs(changes.y-approve.y)<1&&(innerWidth===390||Math.abs(close.y-changes.y)<1&&Math.abs(close.y-approve.y)<1),titleAligned:Math.abs((title.top+title.bottom)/2-(more.top+more.bottom)/2)<2,icons:buttons.map(b=>({name:b.getAttribute('aria-label'),title:b.title,hidden:b.querySelector('.material-icons')?.getAttribute('aria-hidden'),height:b.getBoundingClientRect().height,width:b.getBoundingClientRect().width})),duplicateToast:[...document.querySelectorAll('#toast-host .toast')].some(t=>t.textContent.includes('Agent unavailable')),drafts:window.__drafts.length};})()`));
  }
  for(const r of results){
   assert.deepEqual(r.icons.map(b=>b.name),['Edit comment by You','Delete comment by You'],'draft actions are accessible icons at '+r.width);
   assert.ok(r.icons.every(b=>b.title===b.name.split(' by ')[0]&&b.hidden==='true'&&(r.width!==390||(b.height>=44&&b.width>=44))),'icon names and touch targets at '+r.width);
   if(r.width===390){assert.ok(r.titleWidth>=80,'phone document name keeps the row width beside Comments and the menu (the viewer phone layout, task #23425): '+r.titleWidth);assert.ok(r.headerAligned&&r.titleAligned,'phone title row and single aligned decision row: '+JSON.stringify({headerAligned:r.headerAligned,titleAligned:r.titleAligned,titleWidth:r.titleWidth,geo:r.geo}));}
   assert.equal(r.duplicateToast,false,'review error stays inline without a floating duplicate');assert.equal(r.drafts,1,'failed send retains saved draft');
  }
  // The existing draft editor and delete action still work by real pointer clicks.
  await click('.ac-draft-card [aria-label^="Edit comment by "]');
  await waitFor(`!!document.querySelector('.ac-draft-card textarea')`,'draft editor');
  await click('.ac-draft-card textarea');await ev(`document.querySelector('.ac-draft-card textarea').select();true`);await Input.insertText({text:'Confirm the rollback owner.'});
  await ev(`document.querySelector('.ac-draft-card button').click();true`);
  await waitFor(`window.__drafts[0].body==='Confirm the rollback owner.' && !!document.querySelector('.ac-draft-card [aria-label^="Delete comment by "]:not(:disabled)')`,'draft edit saved');
  await click('.ac-draft-card [aria-label^="Delete comment by "]');await waitFor('window.__drafts.length===0','private draft removed');assert.equal(await ev('window.__batches.length'),0);
  // Published owner comments use the same accessible icon pair.
  await ev(`window.__published=[{id:77,body:'Keep a rollback plan.',parent_id:null,anchor:{whole:true},author:{kind:'owner',subject:'Operator'},created_at:new Date().toISOString(),can:{edit:true,delete:true}}];true`);
  await ev(`import(${S}+'artifact_viewer.js').then(m=>m.openArtifactViewer('${HEX}',{filename:'agent-info.html',mediaType:'text/markdown',from:'Frontend Dev',board:'draft-test'}))`);
  await waitFor(`!!document.querySelector('.ac-card [aria-label^="Edit comment by "]') && !!document.querySelector('.ac-card [aria-label^="Delete comment by "]')`,'published comment icon pair');
  assert.deepEqual(await ev(`[...document.querySelectorAll('.ac-card .ac-comment-icon')].map(b=>b.getAttribute('aria-label'))`),['Edit comment by Operator','Delete comment by Operator'],'published actions identify the author');
  console.log('PASS review header actions: aligned phone header, inline errors, retained drafts, named icon actions and private edit/delete at 1280/390');
 }finally{await client.close();}
})().catch(e=>{console.error(e);process.exit(1);});
