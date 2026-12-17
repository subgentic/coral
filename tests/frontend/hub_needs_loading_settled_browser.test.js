// #27399: a cold two-computer Hub must finish its Needs you count after both sources answer.
const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path');
const { connect } = require('./agent_view_harness');
const { setupHubWorld, BASE } = require('./helpers/hub_world');
const { coralReady } = require('./helpers/wait');
(async () => {
 const {client,Page,Emulation,ev,waitFor}=await connect();
 try {
  await setupHubWorld({client,Page,Emulation,width:390,height:844,mobile:true,inbox:false,needs:true,hubFeed:true});
  await Emulation.setCPUThrottlingRate({rate:4});
  await Page.addScriptToEvaluateOnNewDocument({source:`(() => {
   localStorage.setItem('coral.inbox.tab','needs');localStorage.setItem('coral-inbox-needs-tab','you');
   const fail=new URLSearchParams(location.search).has('fail');const original=window.fetch;window.__answers=[];const held=new Promise(r=>window.__releaseComputer=r);
   window.fetch=async(u,o)=>{const p=new URL(String(u),location.href).pathname;
    await new Promise(r=>setTimeout(r,p.includes('/m2/')?300:80));
    const m=p.match(/^\\/api\\/remote\\/([^/]+)\\/api\\/(operator-asks|proposals)$/);
    if(m && m[1]==='m2') await held;
    if(m && m[1]==='m2' && fail){window.__failedComputer=true;return Response.json({error:'unavailable'},{status:502});}
    if(m){window.__answers.push(m[1]+':'+m[2]);return Response.json(m[2]==='proposals'?{proposals:[]}:m[1]==='m1'?[{board:'same-team',kind:'ask',id:7,asker:'Dev',text:'Ready to release?',at:new Date().toISOString()}]:[]);}
    return original(u,o);
   };
  })()`});
  for (const failed of [false,true]) {
  await Page.navigate({url:BASE+'/inbox/needs'+(failed?'?fail=1':'')});await Page.loadEventFired();await coralReady(ev,'startup','liveList','liveListLoaded','settings');
  await ev(`window.switchNavTab('hub-inbox');import((window.__coralStatic||'/static/')+'inbox_sidebar.js').then(m=>m.openInboxGroup('needs')).then(()=>import((window.__coralStatic||'/static/')+'operator_asks.js')).then(m=>{window.__questionRead=m.refreshOperatorAsks(true);return true})`);
  await waitFor(`document.querySelector('#group-table-view')?.textContent.includes('Ready to release?')`,'the remote question appears',20000);
  const counts=`['[data-needs-tab="you"] .inbox-needs-tab-count','#group-table-view .nl-summary strong','.nl-phone-count'].map(s=>document.querySelector(s)?.textContent)`;
  assert.ok((await ev(counts)).every(s=>/loading/i.test(s)), 'counts stay Loading while the second computer is unanswered');
  await ev('window.__releaseComputer();true');
  await waitFor(`(${counts}).every(s=>s && !/loading/i.test(s))`,'all settled Needs you counts',12000,counts);
  assert.ok((await ev(counts)).every(s=>!/loading/i.test(s)));
  assert.equal(await ev('!!window.__failedComputer'),failed,'the failure case actually receives a failed computer response');
  const dir=process.env.CORAL_SCREENSHOT_DIR;if(dir){fs.mkdirSync(dir,{recursive:true});fs.writeFileSync(path.join(dir,'hub-needs-settled-'+(failed?'failed':'healthy')+'.png'),Buffer.from((await Page.captureScreenshot({format:'png'})).data,'base64'));}
  }
 } finally {await client.close();}
})().catch(e=>{console.error(e);process.exit(1)});
