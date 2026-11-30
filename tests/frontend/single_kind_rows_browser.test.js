// Single-kind lists omit the redundant icon and reclaim its track; mixed lists retain it.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const { framesJs } = require('./helpers/wait');
const BASE = require('./test_base').BASE;
(async () => {
 const { client, Page, Emulation, ev, PRELOAD, install } = await connect();
 const { coralReady } = require('./helpers/wait').bind(ev);
 try {
  await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({source:PRELOAD});
  await Page.navigate({url:BASE+'/'}); await Page.loadEventFired(); await install(); await coralReady();
  for (const width of [1280,390]) for (const zoom of [100,200]) {
   await Emulation.setDeviceMetricsOverride({width,height:844,deviceScaleFactor:1,mobile:width<768});
   const result=await ev(`(async()=>{const R=await import((window.__coralStatic||'/static/')+'inbox_row.js');document.documentElement.style.fontSize='${zoom}%';document.getElementById('single-kind-probe')?.remove();const host=document.createElement('div');host.id='single-kind-probe';host.style.cssText='position:fixed;inset:0;z-index:99999;overflow:auto;background:var(--bg-primary);padding:16px';document.body.append(host);for(const kind of ['goal','task']){for(const single of [false,true]){const list=R.rowList({kind:single?kind:undefined,label:kind+(single?' single':' mixed')});list.append(R.rowOf({kind,key:kind+single,id:104,title:'Ship a clear single kind list',status:{text:'Active'}}).row);host.append(list);}}await ${framesJs(2)};return [...host.querySelectorAll('.ir-list')].map(l=>{const row=l.querySelector('.ir-row'),icon=row.querySelector('.ir-kind'),main=row.querySelector('.ir-title'),r=row.getBoundingClientRect();return {label:l.getAttribute('aria-label'),icon:!!icon&&!!icon.getClientRects().length,offset:main.getBoundingClientRect().left-r.left,right:main.getBoundingClientRect().right,rowRight:r.right};});})()`);
   if(process.env.CORAL_SCREENSHOT_DIR){require('node:fs').mkdirSync(process.env.CORAL_SCREENSHOT_DIR,{recursive:true});require('node:fs').writeFileSync(`${process.env.CORAL_SCREENSHOT_DIR}/single-kind-${width}-${zoom}.png`,Buffer.from((await Page.captureScreenshot({format:'png'})).data,'base64'));}
   for(let i=0;i<result.length;i+=2){const mixed=result[i],single=result[i+1];assert.ok(mixed.icon,`${width}/${zoom}: mixed kind remains`);assert.equal(single.icon,false,`${width}/${zoom}: ${single.label} omits icon`);assert.ok(single.offset<mixed.offset-15,`${width}/${zoom}: no empty icon track: ${JSON.stringify(result)}`);assert.ok(single.right<=single.rowRight+1,`${width}/${zoom}: title stays inside row`);}
  }
  console.log('PASS single-kind goal/task lists omit icons and reclaim the left track at desktop/phone and 200% text; mixed lists keep icons');
 } finally {await client.close();}
})().catch(e=>{console.error(e);process.exit(1);});
