// Task #26980 (v2.1.48 scroll walk, SHOULD 3): after a click in a long preview on Team > Artifacts, PageDown, the arrows, End and Home did nothing: the click left the focus on the page behind the pane, and only
// the wheel scrolled. A click in the preview's body focuses it, so the keys scroll it; Escape still closes the pane and gives the focus back to its row.
const assert = require('node:assert/strict');
const {connect} = require('./agent_view_harness');
const {launchStandIn} = require('./helpers/stand_in_agent');
const {guardSettings} = require('./helpers/settings_guard');
const {removeBoards} = require('./helpers/board_cleanup');
const {coralReady, waitStable} = require('./helpers/wait');
const BASE = require('./test_base').BASE;
(async()=>{
 const {client,Page,Emulation,ev,waitFor,PRELOAD,install}=await connect();
 const {Input}=client;
 const guard=await guardSettings(), B='preview-keys-'+Date.now().toString(36);let author;
 const request=async(method,p,body)=>{const r=await fetch(BASE+p,{method,headers:{'Content-Type':'application/json'},body:body===undefined?undefined:JSON.stringify(body)});return{status:r.status,data:await r.json().catch(()=>({}))};};
 try{
  assert.ok(process.env.CORAL_TEST_DATA_DIR,'isolated runner only');
  await Page.enable();await Page.addScriptToEvaluateOnNewDocument({source:PRELOAD});
  await Emulation.setDeviceMetricsOverride({width:1280,height:900,deviceScaleFactor:1,mobile:false});
  await Page.navigate({url:BASE+'/'});await Page.loadEventFired();await install();await coralReady(ev,'startup','liveList','liveListLoaded','settings');
  await request('POST',`/api/board/${B}/subscribe`,{subscriber_id:'Preview Writer',job_title:'Writer'});
  author=await launchStandIn((m,p,b)=>request(m,p,p==='/api/sessions/launch'?{...b,board_id:B}:b),{displayName:'Preview Writer'});
  const reply=await(await fetch(BASE+'/api/sessions/live')).json(),live=(Array.isArray(reply)?reply:reply.sessions||[]).find(s=>s.session_id===author.sid);assert.ok(live);
  await request('POST',`/api/board/${B}/subscribe`,{subscriber_id:'Preview Writer',job_title:'Writer',session_name:`${live.agent_type}-${author.sid}`});
  const up=await fetch(BASE+`/api/agent/artifacts?session_id=${author.sid}`,{method:'POST',headers:{'X-Coral-Session-Token':author.token,'Content-Type':'application/octet-stream','X-Artifact-Name':B+'-long.md','X-Artifact-Media-Type':'text/markdown'},body:Buffer.from('# Long '+B+'\n\n'+Array.from({length:180},(_,i)=>`Paragraph ${i}: Keep this document open while the team works.\n\n`).join(''))});
  const d=await up.json();assert.equal(up.status,201,JSON.stringify(d));const hex=String(d.digest||d.hex||d.id).replace(/^sha256:/,'');
  await ev(`window.openTeamPage('${B}',{tab:'artifacts'}); true`);
  const ROW=`document.querySelector('#team-page-view [data-artifact-id="${hex}"]')`;
  await waitFor(`${ROW}?.getClientRects().length>0`,'the row',10000);
  await ev(`(()=>{const row=${ROW};(row.matches('button,a')?row:(row.querySelector('.ir-name,.dt-primary')||row)).click();})()`);
  await waitFor(`document.querySelector('#detail-pane .detail-doc')?.textContent.includes('Paragraph 179')`,'the preview',10000);
  const click=async()=>{const p=await ev(`(()=>{const r=document.querySelector('#detail-pane .detail-body').getBoundingClientRect();return{x:r.left+r.width/2,y:r.top+r.height/2};})()`);
   for(const type of ['mousePressed','mouseReleased'])await Input.dispatchMouseEvent({type,x:p.x,y:p.y,button:'left',clickCount:1});};
  const KEYS={PageDown:34,ArrowDown:40,End:35,Home:36,Escape:27,Tab:9};
  const press=async key=>{for(const type of ['rawKeyDown','keyUp'])await Input.dispatchKeyEvent({type,key,code:key,windowsVirtualKeyCode:KEYS[key],nativeVirtualKeyCode:KEYS[key]});};
  await click();
  assert.ok(await ev(`document.querySelector('#detail-pane').contains(document.activeElement)`),'a click in the preview keeps the focus in the pane');
  // Chrome scrolls a key smoothly: each key waits for the scroll to stop, or the next one is pressed into the last one's glide and lost.
  const BODY=`document.querySelector('#detail-pane .detail-body')`;
  const scrolls=async(key,arrived,what)=>{await press(key);await waitStable(ev,`${BODY}.scrollTop`,what,200,{accept:y=>arrived(y)});};
  await scrolls('PageDown',y=>y>200,'PageDown scrolls the preview');
  const end=await ev(`${BODY}.scrollHeight-${BODY}.clientHeight`);
  await scrolls('End',y=>end-y<2,'End goes to the last line');
  await scrolls('Home',y=>y===0,'Home goes back to the top');
  await scrolls('ArrowDown',y=>y>0,'ArrowDown scrolls');
  // A person with no mouse: Tab from the close button reaches the document, which is named, and PageDown scrolls it.
  await scrolls('Home',y=>y===0,'back to the top');
  await ev(`document.querySelector('#detail-pane .detail-close').focus(); true`);
  await press('Tab');
  assert.deepEqual(await ev(`({body:document.activeElement===${BODY},role:${BODY}.getAttribute('role'),name:!!${BODY}.getAttribute('aria-label')})`),{body:true,role:'group',name:true},'Tab from Close reaches the named document');
  await scrolls('PageDown',y=>y>200,'PageDown scrolls the document reached by Tab');
  await press('Escape');await waitFor(`document.querySelector('#detail-pane').hidden`,'Escape closes the preview',4000);
  assert.ok(await ev(`document.activeElement===${ROW}||!!${ROW}?.contains(document.activeElement)||!!document.activeElement?.closest?.('[data-artifact-id="${hex}"]')`),'the focus returns to the row');
  console.log('PASS the keys scroll a clicked preview at 1280; Escape closes it and returns to its row');
 }finally{if(author)await author.stop().catch(()=>{});await removeBoards(ev,[B]);await guard.restore();await client.close();}
})().catch(e=>{console.error(e.message||e);process.exit(1);});
