// #23712: one header Share menu, permission-gated and usable at phone widths.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { connect } = require('./agent_view_harness');
const { coralReady } = require('./helpers/wait');
const { H3, STUB } = require('./helpers/artifact_versions_stub');
const BASE = require('./test_base').BASE;
(async () => {
 const {client,Page,Emulation,ev,waitFor,PRELOAD,install}=await connect();
 // The preview toolbar receives Comments asynchronously. Aim only after the same
 // reachable button has held its position on consecutive observations, as a person sees it.
 const press=async sel=>{
  await ev(`window.__shareAim=null;true`);
  await waitFor(`(()=>{const e=document.querySelector(${JSON.stringify(sel)});if(!e)return false;const r=e.getBoundingClientRect(),x=r.left+r.width/2,y=r.top+r.height/2,key=[r.x,r.y,r.width,r.height].join(',');const old=window.__shareAim;window.__shareAim={key,x,y,hit:!!(r.width&&r.height&&e.contains(document.elementFromPoint(x,y)))};return window.__shareAim.hit&&old?.key===key})()`, 'Share control is steady and reachable');
  const p=await ev(`window.__shareAim`);
  assert.equal(p.hit,true,sel+' is steady and reachable at its centre');
  await client.Input.dispatchMouseEvent({type:'mousePressed',x:p.x,y:p.y,button:'left',clickCount:1});
  await client.Input.dispatchMouseEvent({type:'mouseReleased',x:p.x,y:p.y,button:'left',clickCount:1});
 };
 const before=!!process.env.CORAL_SHARE_BEFORE;
 const S=`(window.__coralStatic || '/static/')`;
 try {
  await Page.enable();await Page.addScriptToEvaluateOnNewDocument({source:PRELOAD});
  for(const width of [1280,390]) for(const theme of ['dark','light']) {
   console.log('Share scene',width,theme);
   await Emulation.setDeviceMetricsOverride({width,height:900,deviceScaleFactor:1,mobile:width===390});
   const setup=async()=>{
   await Page.navigate({url:BASE+'/'});await Page.loadEventFired();await install();await coralReady(ev);await ev(STUB);
   await ev(`document.documentElement.setAttribute('data-theme','${theme}'); (()=>{const real=window.fetch;window.__revealCount=0;window.__shareAllowed=true;window.__finder=true;window.__gdoc=false; window.fetch=(u,o)=>{const p=new URL(String(u),location.origin).pathname; const json=x=>Promise.resolve(new Response(JSON.stringify(x),{headers:{'Content-Type':'application/json'}})); if(p.endsWith('/reveal')){if(o?.method==='POST'){window.__revealCount++;return Promise.resolve(new Response(null,{status:204}));}return window.__shareAllowed?json({local_operator:true,finder:window.__finder}):Promise.resolve(new Response('',{status:403}));} if(p==='/api/dropbox/status')return json({connected:true});if(p==='/api/dropbox/share/${H3}')return json({connected:true,name:'release-plan.md',size:14336,version:3,can_expire:true,team:'Acme',secret:false,folder:'/Shared from Coral/team-a',shares:[]});if(p==='/api/gdoc/status')return json({enabled:window.__gdoc});return real(u,o);};return true;})()`);
   };await setup();
   const open=async server=>{await ev(`import(${S}+'artifact_viewer.js').then(v=>v.openArtifactViewer('${H3}',{filename:'release-plan.md',mediaType:'text/markdown',server:'${server}',sourceNamed:true})).then(()=>true)`);await waitFor(`!!document.querySelector('#artifact-viewer') && !document.querySelector('#artifact-viewer').hidden`,'viewer opens');if(server==='local')await waitFor(`document.querySelector('.artifact-viewer-body h1')?.textContent==='Release plan'`,'file draws');await waitFor(`!document.querySelector('#artifact-viewer').classList.contains('av-opening')`,'viewer finishes opening before toolbar interaction');};
   await open('local');
   await waitFor(`!document.querySelector('.artifact-viewer-dropbox-share')?.hidden`,'Dropbox capability settles');
   const shot=async name=>{if(!process.env.CORAL_SCREENSHOT_DIR)return;fs.mkdirSync(process.env.CORAL_SCREENSHOT_DIR,{recursive:true});fs.writeFileSync(`${process.env.CORAL_SCREENSHOT_DIR}/${name}-${width}-${theme}.png`,Buffer.from((await Page.captureScreenshot({format:'png'})).data,'base64'));};
   await shot(before?'before':'after');
   if(!before && width===390) {
    await waitFor(`(()=>{const b=document.querySelector('.artifact-viewer-details');return b&&!b.hidden})()`, 'Details is available');
    await ev(`document.querySelector('.artifact-viewer-details').click();true`);
    await waitFor(`document.querySelector('.artifact-viewer-details').getAttribute('aria-expanded')==='true'`, 'Details is actually expanded');
    await require('./helpers/wait').waitFor(ev,`(()=>{const mid=s=>{const r=document.querySelector(s).getBoundingClientRect();return r.top+r.height/2};return Math.abs(mid('.artifact-viewer-title')-mid('.artifact-viewer-more'))<=8})()`, 'name and More keep the same phone row with Details expanded', {diag: `JSON.stringify([...document.querySelector('.artifact-viewer-header').children].map(e=>({cls:e.className,box:e.getBoundingClientRect().toJSON(),order:getComputedStyle(e).order,display:getComputedStyle(e).display})))`});
    await shot('phone-details');
    await ev(`document.querySelector('.artifact-viewer-details').click();true`);
    await waitFor(`document.querySelector('.artifact-viewer-details').getAttribute('aria-expanded')==='false'`, 'Details closes');
   }
   const preview = async () => {
    await ev(`(async()=>{const {state}=await import(${S}+'state.js');const {showView}=await import(${S}+'utils.js');window.__m.add('share-preview','P',4,{sleeping:false,session_id:'share-preview-id'});state.currentSession={type:'live',name:'share-preview',session_id:'share-preview-id',agent_type:'claude'};showView('live-session-view');window.PP=await import(${S}+'preview_pane.js');window.PP.setPreviewSession('share-preview-id');window.PP.openArtifactTab('coral://artifacts/${H3}',{filename:'release-plan.md',mediaType:'text/markdown',server:'local',phoneFull:true});return true})()`);
    await waitFor(`getComputedStyle(document.querySelector('#preview-pane')).display!=='none' && !!document.querySelector('#preview-body h1')`,'artifact preview draws');
   };
   if(before){await setup();await preview();await shot('before-preview');continue;}
   assert.equal(await ev(`document.querySelector('.artifact-viewer-share').getAttribute('aria-label')==='Share' && !!document.querySelector('.artifact-viewer-share svg') && document.querySelector('.artifact-viewer-share').textContent.trim()===''`),true,'accessible Share icon, without a text label');
   { // task #24683 (the Operator: the menu goes right of Share): Share, then ⋯, then Close, on one row and in that keyboard order
    const r=await ev(`(()=>{const q=s=>document.querySelector(s),box=s=>{const b=q(s).getBoundingClientRect();return {l:b.left,r:b.right,y:b.top+b.height/2}};const head=q('.artifact-viewer-header');const tabs=[...head.querySelectorAll('button,a[href]')].filter(e=>e.getClientRects().length&&!e.disabled&&e.tabIndex>=0&&!e.closest('[hidden],.menu'));return {share:box('.artifact-viewer-share'),more:box('.artifact-viewer-more'),close:box('.artifact-viewer-close'),tab:tabs.map(e=>e.classList.contains('artifact-viewer-share')?'share':e.classList.contains('artifact-viewer-more')?'more':e.classList.contains('artifact-viewer-close')?'close':'').filter(Boolean)}})()`);
    if(width===390){ assert.ok(r.close.l>=r.more.r-1&&Math.abs(r.close.y-r.more.y)<=8,`390 ${theme}: on a phone ⋯ then Close sit on the name row (Share is an item of ⋯, task #26218): `+JSON.stringify(r)); assert.deepEqual(r.tab.filter(t=>t!=='share'),['more','close'],'390: Tab reaches ⋯ then Close'); }
    else { assert.ok(r.more.l>=r.share.r-1&&Math.abs(r.more.y-r.share.y)<=8&&(r.close.l>=r.more.r-1&&Math.abs(r.close.y-r.more.y)<=8),`${width} ${theme}: ⋯ sits right of Share on one row, and on desktop Close follows on that row: `+JSON.stringify(r)); 
    assert.deepEqual(r.tab,['share','more','close'],`${width} ${theme}: Tab reaches Share, ⋯, Close in that order`); }
   }
   assert.equal(await ev(`!!document.querySelector('.artifact-viewer-share')?.getClientRects().length`),true,'Share is visible in header');
   assert.equal(await ev(`(()=>{const r=document.querySelector('.artifact-viewer-share').getBoundingClientRect();return r.left>=0&&r.right<=innerWidth&&r.top>=0&&r.bottom<=innerHeight})()`),true,'Share stays inside the viewport');
   assert.equal(await ev(`document.querySelector('.artifact-viewer-morewrap .artifact-viewer-dropbox-share')===null`),true,'Dropbox lives only in Share');
   await ev(`document.querySelector('.artifact-viewer-share').click();true`);
   await waitFor(`document.querySelector('.artifact-viewer-share').getAttribute('aria-expanded')==='true'`,'Share opens');
   await waitFor(`document.activeElement===document.querySelector('.artifact-viewer-dropbox-share')`,'first option focused',6000,`JSON.stringify({width:innerWidth,active:document.activeElement?.outerHTML,button:document.querySelector('.artifact-viewer-share')?.outerHTML,menu:document.querySelector('#artifact-viewer-share-menu')?.outerHTML})`);
   assert.equal(await ev(`(()=>{const r=document.querySelector('#artifact-viewer-share-menu').getBoundingClientRect();return r.left>=0&&r.right<=innerWidth&&r.bottom<=innerHeight})()`),true,'menu fits viewport');
   if(width===390) assert.equal(await ev(`[...document.querySelectorAll('#artifact-viewer-share-menu .menu-item:not([hidden])')].every(e=>{const r=e.getBoundingClientRect();return r.width>=44&&r.height>=44})`),true,'phone Share options have 44px targets (Share itself is an item of ⋯, task #26218)');
   await shot('menu');
   await ev(`document.querySelector('.artifact-viewer-reveal').click();true`);
   await waitFor(`window.__revealCount===1`,'reveal posts once');
   await ev(`document.querySelector('.artifact-viewer-share').click();true`);
   await ev(`document.activeElement.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}));true`);
   if(width===390) assert.equal(await ev(`document.querySelector('.artifact-viewer-share').getAttribute('aria-expanded')`),'false','Escape closes Share (on a phone its button is an unseen anchor under ⋯, task #26218)');
   else assert.equal(await ev(`document.activeElement===document.querySelector('.artifact-viewer-share')`),true,'Escape returns focus to Share');
   await ev(`document.querySelector('.artifact-viewer-share').click();true`);
   await waitFor(`document.querySelector('.artifact-viewer-share').getAttribute('aria-expanded')==='true'`,'Share reopens');
   await ev(`document.querySelector('.artifact-viewer-dropbox-share').click();true`);
   await waitFor(`!!document.querySelector('#dropbox-share-dialog[open] .dropbox-share-choices')`,'existing Dropbox dialog is ready');
   await ev(`document.querySelector('#dropbox-share-dialog .modal-close').click();true`);
   await waitFor(`!document.querySelector('#dropbox-share-dialog')?.open`,'Dropbox dialog closes');
   if(width!==390) await waitFor(`document.activeElement===document.querySelector('.artifact-viewer-share')`,'Dropbox returns focus to Share');
   await ev(`document.querySelector('.artifact-viewer-close').click();window.__gdoc=true;true`);await open('local');
   await waitFor(`!document.querySelector('.artifact-viewer-gdoc-share').hidden`,'Google Docs offered when flag on');
   assert.equal(await ev(`document.querySelectorAll('.artifact-viewer-sharewrap .artifact-viewer-gdoc-share').length`),1,'one Google Docs option');
   assert.deepEqual(await ev(`[...document.querySelectorAll('#artifact-viewer-share-menu .menu-item')].map(e=>e.dataset.share)`),['dropbox','google','finder','dropbox-open'],'Google Docs immediately follows Dropbox; Finder, then Open in Dropbox (task #26181, hidden here: the file is not in Dropbox)');
   await ev(`document.querySelector('.artifact-viewer-close').click();window.__shareAllowed=false;true`);await open('local');
   await waitFor(`document.querySelector('.artifact-viewer-sharewrap').hidden`,'non-Operator has no Share');
   await ev(`document.querySelector('.artifact-viewer-close').click();window.__shareAllowed=true;true`);
   await ev(`import(${S}+'state.js').then(({state})=>{state.servers=[...(state.servers||[]).filter(s=>s.id!=='other'),{id:'other',name:'Other computer',status:'online'}];state.serversKnown=true;return true})`);await open('other');
   assert.equal(await ev(`document.querySelector('.artifact-viewer-sharewrap').hidden`),false,'a remote file has Share: it is copied here and shared via this computer\'s Dropbox (task #27546)');
   assert.deepEqual(await ev(`[...document.querySelectorAll('#artifact-viewer-share-menu .menu-item')].filter(e=>!e.hidden).map(e=>e.dataset.share)`),['dropbox'],'a remote file offers only Share via Dropbox: no Finder, Google Docs or Open in Dropbox (task #27546)');
   assert.match(await ev(`document.querySelector('#artifact-viewer-share-menu [data-share=dropbox]').textContent`),/^Share via Dropbox….*does not need Dropbox$/,'the remote item says the other computer does not need Dropbox');
   await setup();await preview();
   await waitFor(`!!document.querySelector('#preview-toolbar .preview-artifact-share') && !document.querySelector('#preview-toolbar .preview-artifact-sharewrap').hidden`,'preview Share is offered');
   assert.equal(await ev(`document.querySelector('.preview-artifact-share').getAttribute('aria-label')==='Share' && !!document.querySelector('.preview-artifact-share svg')`),true,'same accessible icon in preview');
   await shot('after-preview');
   await press('.preview-artifact-share');
   await waitFor(`document.querySelector('.preview-artifact-share').getAttribute('aria-expanded')==='true'`,'preview menu opens',6000,`JSON.stringify({width:innerWidth,active:document.activeElement?.outerHTML,button:document.querySelector('.preview-artifact-share')?.outerHTML,menu:document.querySelector('#preview-artifact-share-menu')?.outerHTML,dialogs:[...document.querySelectorAll('dialog[open]')].map(d=>d.id)})`);
   assert.equal(await ev(`(()=>{const m=document.querySelector('#preview-artifact-share-menu');const r=m.getBoundingClientRect();return r.left>=0&&r.right<=innerWidth&&r.top>=0&&r.bottom<=innerHeight&&[...m.querySelectorAll('.menu-item:not([hidden])')].every(e=>{const t=e.getBoundingClientRect();return e.contains(document.elementFromPoint(t.left+t.width/2,t.top+t.height/2))})})()`),true,'preview menu is on-screen and not clipped');
   assert.equal(await ev(`(()=>{const m=document.querySelector('#preview-artifact-share-menu');return typeof m.showPopover!=='function'||m.matches(':popover-open')})()`),true,'preview menu uses the top layer when supported');
   if(width===390) assert.equal(await ev(`[document.querySelector('.preview-artifact-share'),...document.querySelectorAll('#preview-artifact-share-menu .menu-item:not([hidden])')].every(e=>{const r=e.getBoundingClientRect();return r.width>=44&&r.height>=44})`),true,'phone preview Share/options are 44px');
   await shot('preview-menu');
   await ev(`document.activeElement.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}));true`);
   assert.equal(await ev(`document.activeElement===document.querySelector('.preview-artifact-share') && document.querySelector('.preview-artifact-share').getAttribute('aria-expanded')==='false'`),true,'preview Escape returns to Share');
   if(width===390) assert.equal(await ev(`document.querySelector('#preview-pane').classList.contains('preview-phone-full')`),true,'Escape closes only the menu, keeping the phone preview');
   await press('.preview-artifact-share');
   await waitFor(`document.querySelector('.preview-artifact-share').getAttribute('aria-expanded')==='true'`,'preview menu reopens');
   await press('.preview-artifact-reveal');
   await waitFor(`window.__revealCount===1`,'preview reveal posts once for its file');
   await ev(`window.PP.closeAllTabs();true`);
  }
  if(before) assert.equal(await ev(`!!document.querySelector('.artifact-viewer-share')`),true,'header Share exists');
  if(!before) {
   await Page.navigate({url:BASE+'/'});await Page.loadEventFired();await install();await coralReady(ev);await ev(STUB);
   await ev(`(()=>{const real=window.fetch;window.__shareChecks=0;window.fetch=(u,o)=>{const p=new URL(String(u),location.origin).pathname;const json=x=>Promise.resolve(new Response(JSON.stringify(x),{headers:{'Content-Type':'application/json'}}));if(p.endsWith('/reveal'))return json({local_operator:true,finder:false});if(p==='/api/dropbox/status'){window.__shareChecks++;return json({connected:false});}if(p==='/api/gdoc/status'){window.__shareChecks++;return json({enabled:false});}return real(u,o);};return true;})()`);
   await ev(`import(${S}+'artifact_viewer.js').then(v=>v.openArtifactViewer('${H3}',{filename:'release-plan.md',mediaType:'text/markdown',server:'local',sourceNamed:true})).then(()=>true)`);
   await waitFor(`window.__shareChecks===2`,'all capabilities resolve off');
   assert.equal(await ev(`document.querySelector('.artifact-viewer-sharewrap').hidden`),true,'no applicable action means no Share');
  }
  console.log('PASS Share header menu at 1280/390 in light/dark; local permission, remote refusal, reveal and keyboard');
 } finally {await client.close();}
})().catch(e=>{console.error(e);process.exit(1)});
