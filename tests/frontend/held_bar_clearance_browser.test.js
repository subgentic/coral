// #27342: held notes retain server order and leave the last chat card reachable.
const assert=require('node:assert/strict');
const {connect}=require('./agent_view_harness');
const {BASE}=require('./test_base');
const {coralReady,framesJs}=require('./helpers/wait');
(async()=>{const {client,Page,Emulation,ev,waitFor,PRELOAD,install}=await connect();try{
 await Page.enable();await Page.addScriptToEvaluateOnNewDocument({source:PRELOAD});
 for(const [width,height,touch] of [[390,844,true],[1280,844,false],[844,390,true],[1280,390,false]]){
  await Emulation.setDeviceMetricsOverride({width,height,deviceScaleFactor:1,mobile:touch});await Emulation.setTouchEmulationEnabled({enabled:touch});
  await Page.navigate({url:BASE+'/'});await Page.loadEventFired();await install();await coralReady(ev);
  await ev(`window.__m.add('clearance','A',80,{sleeping:false,agent_type:'claude',session_id:'clearance-id'});true`);
  await waitFor(`window.__qaState.liveSessions.some(s=>s.session_id==='clearance-id')`,'agent');
  await ev(`window.selectLiveSession('clearance','claude','clearance-id','local');true`);
  await waitFor(`window.__rendered().length>20 && !!document.getElementById('composer-queued')`,'chat');
  const result=await ev(`(async()=>{const h=await import((window.__coralStatic||'/static/')+'held_sends.js'),pane=document.getElementById('live-history-messages');
   const last=document.createElement('div');last.className='chat-bubble assistant';last.innerHTML='<p>The final card</p><button>Dismiss</button>';pane.append(last);
   const basePadding=getComputedStyle(pane).paddingBottom,gaps=[];window.__qaState.autoScroll=true;pane.scrollTop=pane.scrollHeight;
   for(const id of [2,1,3]){h.noteHeld('clearance-id',id,'note '+id,id);await ${framesJs(3)};gaps.push(pane.scrollHeight-pane.clientHeight-pane.scrollTop);}
   await ${framesJs(3)};
   const bar=document.getElementById('composer-queued'),card=last.getBoundingClientRect(),button=last.querySelector('button').getBoundingClientRect();
   const result={order:[...bar.querySelectorAll('.composer-queued-text')].map(e=>e.textContent),cardBottom:card.bottom,dismissBottom:button.bottom,barTop:bar.getBoundingClientRect().top};
   for(const id of [1,2,3]){h.noteDone('clearance-id',id,'cancelled');await ${framesJs(3)};gaps.push(pane.scrollHeight-pane.clientHeight-pane.scrollTop);}
   return {...result,gaps,basePadding,emptyPadding:getComputedStyle(pane).paddingBottom};})()`);
  assert.equal(result.emptyPadding,height<500?(touch?'16px':'12px'):(touch?'60px':'56px'),width+'x'+height+': empty bar preserves screen padding after lazy sheet loads');
  assert.ok(result.gaps.every(g=>Math.abs(g)<=1),width+': following chat stays at end through growth and drain '+JSON.stringify(result.gaps));
  assert.deepEqual(result.order,['“note 1”','“note 2”','“note 3”'],width+': sent order');
  if(height>=500) assert.ok(result.cardBottom<=result.barTop+1 && result.dismissBottom<=result.barTop+1,width+': waiting bar clears the final card '+JSON.stringify(result));
 }
}finally{await client.close();}})().catch(e=>{console.error(e);process.exit(1)});
