// #27411: bound unanswered computer counts; framed Needs starts no dashboard count reads.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const { setupHubWorld, BASE } = require('./helpers/hub_world');
const { coralReady, framesJs } = require('./helpers/wait');
(async () => {
 const {client,Page,Emulation,ev,waitFor}=await connect();
 try {
  let framed=false;
  await setupHubWorld({client,Page,Emulation,width:390,height:844,mobile:true,inbox:()=>framed,needs:()=>!framed,hubPages:true,hubFeed:true});
  await Emulation.setCPUThrottlingRate({rate:4});
  await Page.addScriptToEvaluateOnNewDocument({source:`(() => {
   localStorage.setItem('coral.inbox.tab','needs');localStorage.setItem('coral-inbox-needs-tab','you');
   const framed=new URLSearchParams(location.search).has('framed');const original=window.fetch;window.__countReads=[];
   window.fetch=async(u,o)=>{const p=new URL(String(u),location.href).pathname;
    if(['operator-asks','proposals','relayed-grant-notices','team-artifacts'].includes(p.split('/').pop()) || (p.endsWith('/needs-you') && String(u).includes('device_key')))window.__countReads.push(String(u));
    if(framed)return original(u,o);
    await new Promise(r=>setTimeout(r,p.includes('/m2/')?300:80));
    const m=p.match(/^\\/api\\/remote\\/([^/]+)\\/api\\/(operator-asks|proposals)$/);
    if(m && m[1]==='m2') await new Promise((resolve,reject)=>{o?.signal?.addEventListener('abort',()=>reject(o.signal.reason),{once:true});});
    if(m){return Response.json(m[2]==='proposals'?{proposals:[]}:m[1]==='m1'?[{board:'same-team',kind:'ask',id:7,asker:'Dev',text:'Ready to release?',at:new Date().toISOString()}]:[]);}
    return original(u,o);
   };
  })()`});
  await Page.navigate({url:BASE+'/inbox/needs'});await Page.loadEventFired();await coralReady(ev,'startup','liveList','liveListLoaded','settings');
  await ev(`window.switchNavTab('hub-inbox');import((window.__coralStatic||'/static/')+'inbox_sidebar.js').then(m=>m.openInboxGroup('needs')).then(()=>import((window.__coralStatic||'/static/')+'operator_asks.js')).then(m=>{window.__questionRead=m.refreshOperatorAsks(true);return true})`);
  await waitFor(`document.querySelector('#group-table-view')?.textContent.includes('Ready to release?')`,'the remote question appears',20000);
  const counts=`['[data-needs-tab="you"] .inbox-needs-tab-count','#group-table-view .nl-summary strong','.nl-phone-count'].map(s=>document.querySelector(s)?.textContent)`;
  assert.ok((await ev(counts)).every(s=>/loading/i.test(s)), 'counts stay Loading while the second computer is unanswered');
  // The computer accepts the request but never responds; only the count deadline can settle it.
  await waitFor(`(${counts}).every(s=>s && !/loading/i.test(s))`,'all settled Needs you counts',16000,counts);
  assert.ok((await ev(counts)).every(s=>!/loading/i.test(s)));
  assert.ok(await ev(`document.querySelector('#group-table-view')?.textContent.includes('could not') || document.querySelector('#group-table-view')?.textContent.includes('couldn')`),'failed-computer notice is visible');
  framed=true;
  await Page.navigate({url:BASE+'/inbox/needs?framed=1'});await Page.loadEventFired();await coralReady(ev,'startup','liveList','liveListLoaded','settings');
  await ev(`window.__countReads=[];import((window.__coralStatic||'/static/')+'inbox_sidebar.js').then(m=>m.openInboxGroup('needs'))`);
  await waitFor(`!!document.querySelector('iframe[src*="/inbox/hub/needs"]')`,'framed Needs you');
  await ev(`(async()=>{await ${framesJs(4)};return true})()`);
  assert.deepEqual(await ev(`window.__countReads.filter(u=>!u.includes('/team-artifacts?') || new URL(u,location.href).searchParams.get('limit')!=='1')`),[],'framed Needs you starts no extra attention collections (independent limit=1 badge reads are allowed)');
 } finally {await client.close();}
})().catch(e=>{console.error(e);process.exit(1)});
