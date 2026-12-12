// #26033: opening Settings reads totals once; deep recount is explicit and closes with Settings.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const { BASE } = require('./test_base');
(async () => {
 const {client,Page,Emulation,ev,waitFor}=await connect();
 try {
  await Page.enable();
  for(const width of [1280,390]) {
   await Emulation.setDeviceMetricsOverride({width,height:844,deviceScaleFactor:1,mobile:width===390});
   await Page.navigate({url:BASE});await Page.loadEventFired();await waitFor(`typeof window.showSettingsModal==='function'`,'dashboard');
   await ev(`(()=>{const real=window.fetch.bind(window);window.__totals=0;window.__details=0;window.__cancelled=0;window.fetch=(u,o={})=>{if(String(u).includes('/api/system/artifact-store')&&!String(u).includes('/kept')){if(String(u).includes('detail=1')){window.__details++;return new Promise((resolve,reject)=>{o.signal?.addEventListener('abort',()=>{window.__cancelled++;reject(new DOMException('cancelled','AbortError'));},{once:true});});}window.__totals++;return new Promise(resolve=>{window.__totalRelease=()=>resolve(new Response(JSON.stringify({bytes:123,objects:1,max_bytes:1000,received:{unknown:true,max_bytes:1000},detail:{retention:{days:0,kinds:'diffs'}}}),{status:200}));});}return real(u,o);};return true;})()`);
   await ev(`window.showSettingsModal('cleanup');true`);await waitFor(`window.__totals===1`,'one totals read');
   assert.equal(await ev(`window.__details`),0,'open does not start a deep scan');
   await ev(`(async()=>{const m=await import((window.__coralStatic||'/static/')+'settings_storage.js');for(let i=0;i<8;i++)m.loadArtifactStoreSize({fresh:true});return true;})()`);
   assert.equal(await ev(`window.__totals`),1,'simultaneous opens share their totals read');
   await ev(`window.__totalRelease();true`);await waitFor(`!!document.getElementById('settings-storage-recount')`,'explicit recount');
   assert.equal(await ev(`window.__details`),0,'totals response does not start a deep scan');
   await ev(`document.getElementById('settings-storage-recount').click();document.getElementById('settings-storage-recount').click();true`);await waitFor(`window.__details===1`,'one recount');
   await ev(`window.hideSettingsModal(true);true`);await waitFor(`window.__cancelled===1`,'closing cancels recount');
   assert.equal(await ev(`window.__details`),1,'one explicit scan');
  }
 }finally{await client.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
