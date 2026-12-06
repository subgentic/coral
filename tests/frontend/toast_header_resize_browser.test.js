// #24660: a toast follows a phone header whose lazy action row changes its height.
const assert=require('node:assert/strict');
const fs=require('node:fs');
const {connect}=require('./agent_view_harness');
const {framesJs}=require('./helpers/wait');
const {BASE}=require('./test_base');
(async()=>{
 const {client,Page,Emulation,ev,waitFor,PRELOAD,install}=await connect();
 try{
  await Page.enable();await Page.addScriptToEvaluateOnNewDocument({source:PRELOAD});
  for(const width of [390,1280]){
   await Emulation.setDeviceMetricsOverride({width,height:844,deviceScaleFactor:1,mobile:width===390});await Emulation.setTouchEmulationEnabled({enabled:width===390});
   await Page.navigate({url:BASE+'/'});await Page.loadEventFired();await install();
   await ev(`T.state.liveSessions=[{session_id:'o1',name:'toast-probe',display_name:'Worker',agent_type:'claude',status:'idle',server:'local'}];T.render.renderLiveSessions(T.state.liveSessions);window.selectLiveSession('toast-probe','claude','o1');true`);
   await waitFor(`!!document.querySelector('#live-session-view .terminal-header[data-more]')`,'lazy phone header loaded');
   await ev(`import((window.__coralStatic||'/static/')+'notifications.js').then(m=>{m.showToast('Copied to the clipboard',false,10000);return true})`);
   await ev(framesJs(20));
   if(width===390){
    await ev(`const h=document.querySelector('#live-session-view .terminal-header');h.style.minHeight=(h.getBoundingClientRect().height+60)+'px';true`);
    await ev(framesJs(20));
   }
   const r=await ev(`(()=>{const t=document.querySelector('#toast-host>.toast').getBoundingClientRect(),h=document.querySelector('#live-session-view .terminal-header').getBoundingClientRect();return {top:t.top,right:t.right,bottom:t.bottom,headerBottom:h.bottom,width:innerWidth,height:innerHeight}})()`);
   console.log(width,JSON.stringify(r));
   if(process.env.CORAL_SCREENSHOT_DIR){fs.mkdirSync(process.env.CORAL_SCREENSHOT_DIR,{recursive:true});fs.writeFileSync(process.env.CORAL_SCREENSHOT_DIR+'/toast-header-'+width+'.png',Buffer.from((await Page.captureScreenshot({format:'png'})).data,'base64'));}
   if(width===390)assert.ok(r.top>=r.headerBottom,'toast follows a late header height change');
   else{assert.ok(r.right>r.width-50&&r.right<=r.width,'desktop toast stays on the right');assert.ok(r.top>r.height/2&&r.bottom<=r.height,'desktop toast stays in the lower half');}
  }
 }finally{await client.close();}
 console.log('PASS toast follows late phone header resizing and keeps its desktop corner');
})().catch(e=>{console.error(e);process.exitCode=1});
