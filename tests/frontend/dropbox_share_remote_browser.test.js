// #27546: remote bytes go to this computer's Dropbox only after copy/confirmation.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const { coralReady } = require('./helpers/wait');
const BASE = require('./test_base').BASE;
const HEX = 'a'.repeat(64), SOURCE = '<img src=x onerror="window.__injected=1"> Remote';
(async () => {
 const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
 const text = () => ev(`document.getElementById('dropbox-share-dialog').textContent`);
 const close = async () => { await ev(`document.querySelector('#dropbox-share-dialog .modal-close')?.click();true`); await waitFor(`!document.querySelector('#dropbox-share-dialog[open]')`,'closed'); };
 try {
  await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({source:PRELOAD});
  for (const width of [1280,390]) {
   await Emulation.setDeviceMetricsOverride({width,height:900,deviceScaleFactor:1,mobile:width===390});
   await Page.navigate({url:BASE+'/'}); await Page.loadEventFired(); await install(); await coralReady(ev);
   await ev(`(async()=>{
    const root=window.__coralStatic||'/static/',{state}=await import(root+'state.js');
    state.cloud=false;state.hub=false;state.servers=[{id:'r7',label:${JSON.stringify(SOURCE)},status:'online'}];
    state.currentSession={type:'live',name:'remote agent',session_id:'sid7',server:'r7'};
    window.__calls=[];window.__mode='ok';window.__team='';window.__canExpire=true;window.__hold=false;window.__secret=false;
    const real=window.fetch.bind(window),json=(b,status=200)=>Promise.resolve(new Response(JSON.stringify(b),{status,headers:{'Content-Type':'application/json'}}));
    window.fetch=(u,o={})=>{const url=new URL(String(u),location.href),p=url.pathname;
     if(p==='/api/dropbox/share-remote') {const b=JSON.parse(o.body);window.__calls.push({route:p,...b});
      if(b.step==='pull') {if(window.__mode!=='ok')return json({code:window.__mode,error:'<img src=x onerror="window.__injected=1">',max:68157440},409);
       const result={pull:'b'.repeat(32),name:'<b>report</b>.md',size:2048,secret:window.__secret,team:window.__team,can_expire:window.__canExpire};
       if(window.__holdPull)return new Promise(resolve=>window.__releasePull=()=>resolve(new Response(JSON.stringify(result),{status:200})));return json(result);}
      if(b.step==='share') {const result=window.__shareError?{code:window.__shareError}:{id:7,name:b.name,link:'https://www.dropbox.com/s/test/report',people:1};
       if(window.__hold)return new Promise(resolve=>window.__release=()=>resolve(new Response(JSON.stringify(result),{status:window.__shareError?410:200})));return json(result,window.__shareError?410:200);}
      return json({cancelled:true});}
     if(p==='/api/share/providers')return json({providers:[{id:'dropbox',label:'Dropbox',connected:true,capabilities:{email:true,link:true}}]});
     if(p==='/api/dropbox/share-contacts')return json({emails:[]});
     if(p==='/api/dropbox/connect'){window.__calls.push({path:p});return json({code:'open_on_127',error:'Open http://127.0.0.1:8420'},409);}
     return real(u,o);};
    const host=document.createElement('div');document.body.append(host);window.__sharing=(await import(root+'artifact_sharing.js')).artifactSharing(host,{footer:true});
    window.__shareHost=host;await window.__sharing.open('${HEX}',{server:'r7',filename:'remote.md'});
    return true;
   })()`);
   assert.ok(await ev(`window.__shareHost.textContent.includes('Uses your Dropbox; '+${JSON.stringify(SOURCE)})`),'remote artifact entry says whose Dropbox');
   const open = async () => { await ev(`window.__shareHost.querySelector('[data-share="dropbox"]').click();true`); await waitFor(`!!document.querySelector('#dropbox-share-dialog[open] #dropbox-share-name')`,'copied confirmation form'); };
   await open();
   assert.ok((await text()).includes(SOURCE) && (await text()).includes('Copied to this computer only'),'source and private staging explanation');
   assert.equal(await ev(`!!document.querySelector('#dropbox-share-dialog img')||Array.from(document.querySelectorAll('#dropbox-share-dialog b')).some(b=>b.textContent==='report')||!!window.__injected`),false,'untrusted name/label stays text');
   // Task #27604: the account's team and expiry come with the copy, as for a local file; no 'not available' line.
   assert.ok(!(await text()).includes('not available')&&(await text()).includes('It expires in 30 days.'),'expiry from the account');
   assert.equal(await ev(`!!document.querySelector('#dropbox-share-dialog input[value="team"]')`),false,'no team: no team choice');
   assert.equal(await ev(`window.__calls.filter(x=>x.step==='share').length`),0,'pull does not share');
   await close();await waitFor(`window.__calls.some(x=>x.step==='cancel')`,'cancel deletes staged copy');
   await open();
   await ev(`(()=>{window.__hold=true;const e=document.getElementById('dropbox-share-emails');e.value='person@example.com';e.dispatchEvent(new Event('input'));const b=document.querySelector('#dropbox-share-dialog .modal-footer .btn-primary');b.click();window.__disabled=b.disabled;b.click();return true;})()`);
   assert.ok(await ev(`window.__disabled`),'Share disabled during request');
   assert.equal(await ev(`window.__calls.filter(x=>x.step==='share').length`),1,'double click sends once');
   assert.ok(await ev(`(()=>{const b=window.__calls.find(x=>x.step==='share');return b.confirm===true&&b.pull==='b'.repeat(32)&&!b.server&&!b.digest&&!b.path;})()`),'share submits staged id only');
   await ev(`window.__release();true`);await waitFor(`/Shared with 1 person/.test(document.getElementById('dropbox-share-dialog').textContent)`,'share result');await close();
   const direct = async () => { await ev(`(async()=>{const m=await import((window.__coralStatic||'/static/')+'dropbox_share.js');void m.openShareDialog({remote:{server:'r7',label:${JSON.stringify(SOURCE)},kind:'artifact',digest:'${HEX}'},opener:window.__shareHost.querySelector('button')});}) ();true`); };
   const beforeCancel=await ev(`window.__calls.filter(x=>x.step==='cancel').length`);
   await ev(`window.__holdPull=true;true`);await direct();
   await waitFor(`!!window.__releasePull&&document.getElementById('dropbox-share-dialog').textContent.includes('Copying ')`,'copy pending');
   await close();await ev(`window.__releasePull();window.__holdPull=false;true`);
   await waitFor(`window.__calls.filter(x=>x.step==='cancel').length>${beforeCancel}`,'late copy cancelled after close');
   for(const code of ['remote_offline','too_large','changed','private','private_unknown']) {
    await ev(`window.__mode=${JSON.stringify(code)};true`);await direct();await waitFor(`!!document.querySelector('#dropbox-share-dialog[open] [role=alert]:not([hidden])')`,'pull refusal '+code);
    assert.ok(await ev(`!document.querySelector('#dropbox-share-dialog [role=alert]').hidden&&document.querySelector('#dropbox-share-dialog [role=alert]').textContent.length>0`),'refusal announced');
    assert.equal(await ev(`document.activeElement.textContent`),'Copy again','retry focused after refusal');
    if(code==='too_large')assert.ok((await text()).includes('This file is over the 65 MiB limit'),'limit stated without unknown size');
    assert.ok(!(await text()).includes('Copying '),'refusal replaces copying');assert.equal(await ev(`!!document.querySelector('#dropbox-share-dialog img')`),false,'error text safe');await close();
   }
   await ev(`window.__mode='not_connected';true`);await direct();await waitFor(`!!document.querySelector('#dropbox-share-dialog[open] .modal-footer .btn-primary')`,'local connect');
   assert.ok((await text()).includes('Connect Dropbox'),'connect your local Dropbox');
   await ev(`document.querySelector('#dropbox-share-dialog .btn-primary').click();true`);await waitFor(`document.getElementById('dropbox-share-dialog').textContent.includes('127.0.0.1')`,'existing local connect handoff');await close();
   await ev(`window.__mode='ok';window.__hold=false;window.__shareError='expired';true`);await open();
   await ev(`(()=>{const e=document.getElementById('dropbox-share-emails');e.value='person@example.com';e.dispatchEvent(new Event('input'));document.querySelector('#dropbox-share-dialog .btn-primary').click();return true;})()`);
   await waitFor(`document.getElementById('dropbox-share-dialog').textContent.includes('expired after 10 minutes')`,'expired copy error');await close();
   // Task #27604: a team account offers its team for the remote copy, and a basic plan says it cannot expire the link.
   await ev(`window.__shareError='';window.__team=${JSON.stringify('<i>Acme</i> Lab')};window.__canExpire=false;true`);await open();
   assert.ok((await text()).includes('People in <i>Acme</i> Lab (your Dropbox team)')&&!(await text()).includes('not available'),'team choice offered, as text');
   assert.ok((await text()).includes('Your Dropbox plan cannot set an expiry'),'basic plan stated');
   assert.equal(await ev(`!!document.querySelector('#dropbox-share-dialog i')`),false,'team name stays text');
   await ev(`(()=>{document.querySelector('#dropbox-share-dialog input[value="team"]').click();document.getElementById('dropbox-share-link-ok').click();document.querySelector('#dropbox-share-dialog .modal-footer .btn-primary').click();return true;})()`);
   await waitFor(`window.__calls.some(x=>x.step==='share'&&x.audience==='team')`,'team share sent on the staged copy');
   assert.ok(await ev(`window.__calls.filter(x=>x.step==='share'&&x.audience==='team').every(x=>x.pull==='b'.repeat(32)&&x.confirm===true)`),'team share submits the staged id');
   await close();await ev(`window.__team='';window.__canExpire=true;true`);
   // Agent preview sends a file identity directly, not a remote artifact-write request.
   await ev(`(async()=>{window.__shareError='';const b=document.createElement('button');b.setAttribute('aria-controls','remote-file-share-menu');document.body.append(b);window.__previewButton=b;await(await import((window.__coralStatic||'/static/')+'preview_file_share.js')).toggleShareMenu(b,{filepath:'docs/<report>.md'});return true;})()`);
   assert.ok(await ev(`document.getElementById('remote-file-share-menu').textContent.includes('Uses your Dropbox')`),'remote preview entry');
   await ev(`document.querySelector('#remote-file-share-menu [data-share="dropbox"]').click();true`);await waitFor(`!!document.querySelector('#dropbox-share-dialog #dropbox-share-name')`,'agent file copied');
   assert.ok(await ev(`window.__calls.some(x=>x.step==='pull'&&x.kind==='file'&&x.session==='remote agent'&&x.path==='docs/<report>.md')`),'agent file source on local pull route');
   assert.ok(await ev(`document.documentElement.scrollWidth<=innerWidth+1`),'fits phone/desktop');await close();
   console.log('PASS remote Dropbox at '+width);
  }

 } finally {await client.close();}
})().catch(e=>{console.error(e);process.exit(1);});
