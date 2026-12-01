// #23568: shared row actions occupy the choices' line, never a separate blank band.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { connect } = require('./agent_view_harness');
const { coralReady, framesJs } = require('./helpers/wait');
const { setTheme } = require('./helpers/contrast');
const BASE = require('./test_base').BASE;
(async () => {
 const {client,Page,Emulation,ev,PRELOAD,install}=await connect(), failures=[];
 try {
  await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({source:PRELOAD});
  for(const width of [1280,390]) for(const theme of ['light','dark']) {
   await Emulation.setDeviceMetricsOverride({width,height:900,deviceScaleFactor:1,mobile:false});
   await Page.navigate({url:BASE});await Page.loadEventFired();await install();await coralReady(ev);await setTheme(ev,theme);
   await ev(`(async()=>{const root=window.__coralStatic||'/static/';const {rowOf,rowList}=await import(root+'inbox_row.js');const l=document.createElement('link');l.rel='stylesheet';l.href=root+'css/inbox_row.css';document.head.append(l);await new Promise(r=>{l.onload=r});
    const host=document.createElement('main');host.id='action-line-fixture';host.style.cssText='position:fixed;inset:80px 12px 12px;z-index:100;background:var(--bg-primary);overflow:auto';document.body.append(host);
    const list=rowList({select:true,fold:true});host.append(list);const meta=[{strong:'Harbor draft'}];const base={team:{text:'harbor-web'},agent:{name:'Dev'},status:{text:'Active'},time:{at:'2026-11-27T09:00:00Z'},more:[{label:'Save for later',run(){}}]};
    for(const kind of ['question','goal','task','item','agent']) {const m={...base,key:kind,kind,title:kind==='goal'?'Launch the harbor draft':kind==='question'?'Check the sender authentication results':kind+' row',context:meta,actions:kind==='question'?[]:[{label:kind==='goal'?'Open goal':'Open',run(){}}]};if(kind==='question'){m.body={text:['Check SPF, DKIM and DMARC and send the results.']};m.choices={actions:[{label:'Reply with results',run(){}},{label:'Write an answer',run(){}}]};}if(kind==='goal')m.fold={open:false,controls:'example-goal'};const r=rowOf(m,{phone:${width===390}}).row;r.style.setProperty('visibility','visible');list.append(r);r.querySelector('.ir-actions').style.visibility='visible';}
   })()`);await ev(framesJs(3));
   const read=await ev(`(()=>{const R=e=>{const r=e.getBoundingClientRect();return {top:r.top,bottom:r.bottom,left:r.left,right:r.right,height:r.height}};return [...document.querySelectorAll('#action-line-fixture .ir-row')].map(r=>({kind:r.dataset.irKind,row:R(r),meta:R(r.querySelector('.ir-context')),actions:[...r.querySelectorAll('.ir-choices .btn,.ir-actions .btn')].filter(b=>b.getClientRects().length&&getComputedStyle(b).visibility!=='hidden').map(b=>({text:b.textContent,...R(b)}))}))})()`);
   console.log(width,theme,JSON.stringify(read));
   const q=read.find(r=>r.kind==='question'), choice=q.actions.find(b=>b.text==='Reply with results'), more=q.actions.find(b=>b.text==='⋯');
   if(!choice||!more||Math.abs(choice.top-more.top)>1||Math.abs(choice.bottom-more.bottom)>1)failures.push(`${width} ${theme}: More and reply boxes differ ${JSON.stringify(q.actions)}`);
   if(width===1280)for(const r of read.filter(r=>r.kind!=='question')){const a=r.actions[0];if(a&&a.top-r.meta.bottom>8)failures.push(`${width} ${theme}: ${r.kind} meta/action gap ${a.top-r.meta.bottom}>8`);}
   if(read.some(r=>r.row.left<0||r.row.right>width))failures.push(`${width} ${theme}: row outside viewport`);
   if(process.env.CORAL_SCREENSHOT_DIR){fs.mkdirSync(process.env.CORAL_SCREENSHOT_DIR,{recursive:true});fs.writeFileSync(`${process.env.CORAL_SCREENSHOT_DIR}/action-line-${width}-${theme}.png`,Buffer.from((await Page.captureScreenshot({format:'png'})).data,'base64'));}
  }
  assert.deepEqual(failures,[]);console.log('PASS shared action lines: question, goal, task, item and agent at both widths/themes');
 }finally{await client.close();}
})().catch(e=>{console.error(e);process.exit(1)});
