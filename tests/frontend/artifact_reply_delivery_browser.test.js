// #25569: delivery belongs under each owner reply, including after reopening the page.
const assert = require('node:assert/strict');
const {connect}=require('./agent_view_harness');
const {coralReady}=require('./helpers/wait');
const {STUB,HEX}=require('./helpers/comments_scale');
const {BASE}=require('./test_base');
const fs=require('node:fs'),path=require('node:path');
const created='2026-12-10T10:00:00Z',read='2026-12-10T10:02:00Z';
const comments=[
 {id:1,parent_id:null,body:'Agent started this thread.',author:{kind:'agent',subject:'Writer',name:'Writer'},created_at:'2026-12-10T09:00:00Z',anchor:{whole:true},asks:[{agent:'Writer',open:true,read_at:read,replies:0}]},
 {id:2,parent_id:1,body:'Owner reply received by Writer.',author:{kind:'owner',subject:'Operator'},created_at:created,deliveries:[{agent:'Writer',read_at:read}]},
 {id:3,parent_id:1,body:'Writer answered.',author:{kind:'agent',subject:'Writer',name:'Writer'},created_at:'2026-12-10T10:03:00Z'},
 {id:5,parent_id:1,body:'Legacy reply has no receipt.',author:{kind:'owner',subject:'Operator'},created_at:created},
 {id:4,parent_id:1,body:'Owner follow-up not read yet.',author:{kind:'owner',subject:'Operator'},created_at:'2026-12-10T10:04:00Z',deliveries:[{agent:'Writer'}]},
];
(async()=>{
 const {client,Page,Emulation,ev,waitFor,PRELOAD,install}=await connect();const failures=[];
 try{
  await Page.enable();await Page.addScriptToEvaluateOnNewDocument({source:PRELOAD});
  for(const width of [1280,390])for(const reload of [false,true]){
   await Emulation.setDeviceMetricsOverride({width,height:844,deviceScaleFactor:1,mobile:width===390});
   await Page.navigate({url:BASE+'/'});await Page.loadEventFired();await install();await coralReady(ev);
   if(reload){await Page.reload({ignoreCache:true});await Page.loadEventFired();await install();await coralReady(ev);}
   await ev(STUB({filename:'reply.txt',content:'Thread document',mediaType:'text/plain',comments:comments.map(c=>reload&&c.id===1?{...c,resolved_at:read}:c),draftsSupported:false}).replace('mine: true', "mine: c.author.kind === 'owner'"));
   await ev(`import((window.__coralStatic||'/static/')+'artifact_viewer.js').then(v=>v.openArtifactViewer('${HEX}',{filename:'reply.txt',board:'reply-team'}))`);
   await ev(`(()=>{const b=document.querySelector('#artifact-viewer .ac-toggle');if(b.getAttribute('aria-expanded')!=='true')b.click();return true;})()`);
   if(reload){await waitFor(`!!document.querySelector('.ac-showresolved')`,'resolved filter');await ev(`document.querySelector('.ac-showresolved').click();true`);}
   await waitFor(`!!document.querySelector('.ac-entry[data-id="4"]')`,'reply thread loaded');
   if(!reload){
    await ev(`(()=>{const fetch=window.fetch;window.fetch=async(u,o={})=>{const r=await fetch(u,o);if(o.method==='POST'&&String(u).includes('/comments')){const c=await r.clone().json();c.deliveries=[{agent:'Writer'}];const stored=window.__cs.find(x=>x.id===c.id);if(stored)stored.deliveries=c.deliveries;return new Response(JSON.stringify(c),{status:201,headers:{'Content-Type':'application/json'}});}return r;};document.querySelector('.ac-replybox').click();return true;})()`);
    await waitFor(`!!document.querySelector('.ac-composer textarea')`,'reply composer');
    await ev(`(()=>{const t=document.querySelector('.ac-composer textarea');t.value='New live reply';t.dispatchEvent(new Event('input',{bubbles:true}));document.querySelector('.ac-composer').requestSubmit();return true;})()`);
    await waitFor(`!!document.querySelector('.ac-entry[data-id="100000"] .ac-ask-status')`,'live reply keeps receipt');
    const live=await ev(`document.querySelector('.ac-entry[data-id="100000"] .ac-ask-status').textContent`);
    if(!/^Sent to Writer/.test(live))failures.push(`${width}: live reply: ${live}`);
   }
   const lines=await ev(`Object.fromEntries([2,4].map(id=>[id,document.querySelector('.ac-entry[data-id="'+id+'"] .ac-ask-status')?.textContent||'']))`);
   if(!/^Read by Writer,/.test(lines[2]))failures.push(`${width}/${reload}: read reply: ${JSON.stringify(lines)}`);
   if(!/^Sent to Writer/.test(lines[4]))failures.push(`${width}/${reload}: unread follow-up: ${JSON.stringify(lines)}`);
   assert.equal(await ev(`!!document.querySelector('.ac-entry[data-id="5"] .ac-ask-status')`),false,'legacy reply never borrows thread read status');
   await ev(`document.querySelector('.ac-entry[data-id="2"]').scrollIntoView({block:'center'});true`);
   const dir=process.env.CORAL_SCREENSHOT_DIR;if(dir){fs.mkdirSync(dir,{recursive:true});fs.writeFileSync(path.join(dir,`reply-${width}-${reload}.png`),Buffer.from((await Page.captureScreenshot({format:'png'})).data,'base64'));}
  }
  assert.deepEqual(failures,[]);
 }finally{await client.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
