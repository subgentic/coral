// #23139: at 390 the team is on the strip's line below, as on every row. #22746: the shared row's reference numbers share its first line, before the team,
// stay muted and clickable at desktop/phone/200% text, and Saved files omit review quotes. A Saved file names its goal by title, no #N (task #23888): wider than a number, at 390 and 200% text the file name beside it wraps, so a named goal sits within the title's lines rather than on its centre.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { connect } = require('./agent_view_harness');
const { coralReady } = require('./helpers/wait');
const { auditRegion } = require('./helpers/contrast');
const BASE = require('./test_base').BASE;
(async () => {
 const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
 const failures=[];
 try {
  await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({source:PRELOAD});
  for(const width of [1280,390]) for(const font of [16,32]) for(const theme of ['dark','light']) {
   const tag=`${width}-${font}-${theme}`;
   await Emulation.setDeviceMetricsOverride({width,height:1000,deviceScaleFactor:1,mobile:width===390});
   await Page.navigate({url:BASE+'/'}); await Page.loadEventFired(); await install(); await coralReady(ev);
   await ev(`(async()=>{const S=window.__coralStatic||'/static/',R=await import(S+'inbox_row.js'),saved=await import(S+'saved_ledger.js');
    document.documentElement.dataset.theme=${JSON.stringify(theme)};document.documentElement.style.fontSize='${font}px';window.__refClicks=[];
    const box=document.createElement('div');box.id='refs-fixture';box.style.cssText='position:fixed;inset:0;z-index:10000;padding:12px;overflow:auto;background:var(--bg-primary)';document.body.append(box);
    const list=R.rowList({label:'References'});box.append(list);
    for(const kind of ['question','permission','item','message','task']) { const m={kind:kind==='message'?'item':kind,file:kind==='message'?'message':'doc',key:kind,title:'A deliberately long title that should yield to the reference numbers and the team name',open:{run:()=>window.__refClicks.push('open')},
     context:[{quote:'The question remains on its own line'},{agent:{name:'Developer',run:()=>window.__refClicks.push('agent')}},{goal:{id:334,title:'Full goal title',run:()=>window.__refClicks.push('goal')}},{task:{id:21841,title:'Full task title',run:()=>window.__refClicks.push('task')}}],team:{text:'harbor-web',run:()=>window.__refClicks.push('team')},status:{text:'New',tone:'blue'}};list.append(R.rowOf(m,{phone:${width===390}}).row); }
    const facts={kind:'file',key:'saved-file',name:'review.md',label:'review.md',text:'Please approve the review question',goal:{text:'#334 Full goal title',open:()=>{}},team:{text:'harbor-web',open:()=>{}},open:()=>{},more:[]};
    list.append(R.rowOf(saved.toRow(facts),{phone:${width===390}}).row);return true})()`);
   await waitFor(`document.querySelectorAll('#refs-fixture .ir-row').length===6`,tag+' rows');
   const metrics=await ev(`(()=>{const center=n=>{const r=document.createRange();r.selectNodeContents(n);const b=r.getBoundingClientRect();return {x:b.x,right:b.right,y:b.y+b.height/2,width:b.width}};const probe=document.createElement('span');probe.style.color='var(--text-muted)';document.body.append(probe);const muted=getComputedStyle(probe).color;probe.remove();return [...document.querySelectorAll('#refs-fixture .ir-row')].map(row=>{const links=[...row.querySelectorAll('.ir-link')].filter(n=>/^#334$|^task #21841$/.test(n.textContent.trim())||(n.classList.contains('ir-goal-named')&&n.textContent.trim()==='Full goal title')),team=row.querySelector('.ir-team'),title=row.querySelector('.ir-name'),t=team&&center(team);return {key:row.dataset.rowKey,refs:links.map(n=>({named:n.classList.contains('ir-goal-named'),text:n.textContent.trim(),rect:center(n),color:getComputedStyle(n).color,decoration:getComputedStyle(n).textDecorationLine,aria:n.getAttribute('aria-label')})),team:t,teamWidth:team?.getBoundingClientRect().width,titleWidth:title.getBoundingClientRect().width,titleTop:title.getBoundingClientRect().top,titleBottom:title.getBoundingClientRect().bottom,title:center(title),muted,quote:!!row.querySelector('.ir-quote-line'),overflow:row.scrollWidth-row.clientWidth}})})()`);
   for(const m of metrics) {
    const expected=m.key==='saved-file'?1:2;
    if(m.refs.length!==expected||m.refs.some(r=>!m.team||(tag.startsWith('390')?r.rect.y>=m.team.y-3:Math.abs(r.rect.y-m.team.y)>12||r.rect.right>m.team.x+1)||(r.named?r.rect.y<m.titleTop||r.rect.y>m.titleBottom:Math.abs(r.rect.y-m.title.y)>3)||r.color!==m.muted||r.decoration!=='none')||m.titleWidth<12||m.teamWidth<12||m.overflow>1) failures.push(tag+': '+JSON.stringify(m));
    if(m.key==='saved-file'&&m.quote) failures.push(tag+': Saved file still shows a review quote');
   }
   const contrast=await auditRegion(ev,['#refs-fixture .ir-numbered']);
   if(contrast.fails.length)failures.push(tag+': reference contrast '+JSON.stringify(contrast));
   const focus=await ev(`(()=>{const a=document.querySelector('#refs-fixture .ir-numbered');a.focus({focusVisible:true});const u=getComputedStyle(a).textDecorationLine;a.blur();return u})()`);
   if(!focus.includes('underline'))failures.push(tag+': focused reference is not underlined');
   const clicks=await ev(`(()=>{const row=document.querySelector('#refs-fixture .ir-row');for(const text of ['#334','task #21841'])[...row.querySelectorAll('.ir-link')].find(n=>n.textContent.trim()===text).click();row.querySelector('.ir-team .team-label-link').click();return window.__refClicks})()`);
   if(JSON.stringify(clicks)!==JSON.stringify(['goal','task','team']))failures.push(tag+': wrong delegated links '+JSON.stringify(clicks));
   if(process.env.CORAL_SCREENSHOT_DIR){fs.mkdirSync(process.env.CORAL_SCREENSHOT_DIR,{recursive:true});fs.writeFileSync(process.env.CORAL_SCREENSHOT_DIR+'/refs-'+tag+'.png',Buffer.from((await Page.captureScreenshot({format:'png'})).data,'base64'));}
  }
  assert.deepEqual(failures,[],'inline reference placement, muted colour, preserved targets and Saved quote omission');
  console.log('row_refs_inline: 8 desktop/phone/theme/text-size scenarios passed');
 } finally {await client.close();}
})().catch(e=>{console.error(e);process.exit(1)});
