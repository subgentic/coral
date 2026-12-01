// #23568: shared row actions occupy the choices' line, never a separate blank band.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { connect } = require('./agent_view_harness');
const { coralReady, framesJs } = require('./helpers/wait');
const { setTheme } = require('./helpers/contrast');
const BASE = require('./test_base').BASE;
(async () => {
 const {client,Page,Emulation,ev,waitFor,PRELOAD,install}=await connect(), failures=[];
 try {
  await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({source:PRELOAD});
  for(const width of [1280,390]) for(const theme of ['light','dark']) {
   await Emulation.setDeviceMetricsOverride({width,height:900,deviceScaleFactor:1,mobile:false});
   await Page.navigate({url:BASE});await Page.loadEventFired();await install();await coralReady(ev);await setTheme(ev,theme);
   await ev(`(async()=>{const root=window.__coralStatic||'/static/';const {rowOf,rowList}=await import(root+'inbox_row.js');const l=document.createElement('link');l.rel='stylesheet';l.href=root+'css/inbox_row.css';document.head.append(l);await new Promise(r=>{l.onload=r});
    const host=document.createElement('main');host.id='action-line-fixture';host.style.cssText='position:fixed;inset:80px 12px 12px;z-index:100;background:var(--bg-primary);overflow:auto';document.body.append(host);
    const skin=document.createElement('link');skin.rel='stylesheet';skin.href=root+'css/needs_ledger.css';document.head.append(skin);await new Promise(r=>{skin.onload=r});const list=rowList({select:true,fold:true});host.append(list);const meta=[{strong:'Harbor draft'}];const base={team:{text:'harbor-web'},agent:{name:'Dev'},status:{text:'Active'},time:{at:'2026-11-27T09:00:00Z'},more:[{label:'Save for later',run(){}}]};
    for(const kind of ['question','owned-question','goal','task','item','agent']) {const m={...base,key:kind,kind,title:kind==='goal'?'Launch the harbor draft':kind==='question'?'Check the sender authentication results':kind+' row',context:meta,actions:kind==='question'?[]:[{label:kind==='goal'?'Open goal':'Open',run(){}}]};if(kind==='question'){m.body={text:['Check SPF, DKIM and DMARC and send the results.']};m.choices={actions:[{label:'Reply with results',run(){}},{label:'Write an answer',run(){}}]};}if(kind==='item')m.actions=[{label:'Save for later',icon:'bookmark',run(){}},{label:'Mark unread',run(){}}];if(kind==='owned-question'){m.kind='question';m.title='View-owned reply controls';const c=document.createElement('div');c.className='nl-actions';for(const t of ['Reply with results','Write an answer']){const b=document.createElement('button');b.className='btn btn-small';b.textContent=t;b.onclick=()=>window.__ownedClicks=(window.__ownedClicks||0)+1;c.append(b);}m.choices=c;}if(kind==='goal')m.fold={open:false,controls:'example-goal'};const r=rowOf(m,{phone:${width===390}}).row;r.style.setProperty('visibility','visible');if(kind==='owned-question')r.classList.add('needs-ledger','nl-question');list.append(r);r.querySelector('.ir-actions').style.visibility='visible';const c=r.querySelector('.nl-actions');if(c)c.style.visibility='visible';}
   })()`);await ev(framesJs(3));
   const read=await ev(`(()=>{const R=e=>{const r=e.getBoundingClientRect();return {top:r.top,bottom:r.bottom,left:r.left,right:r.right,height:r.height}};return [...document.querySelectorAll('#action-line-fixture .ir-row')].map(r=>({kind:r.dataset.irKind,row:R(r),meta:R(r.querySelector('.ir-context')),actions:[...r.querySelectorAll('.ir-choices .btn,.ir-actions .btn')].filter(b=>b.getClientRects().length&&getComputedStyle(b).visibility!=='hidden').map(b=>({text:b.textContent,icon:b.classList.contains('btn-icon'),padding:getComputedStyle(b).paddingInlineStart,gap:getComputedStyle(b.parentElement).columnGap,...R(b)}))}))})()`);
   console.log(width,theme,JSON.stringify(read));
   const q=read.find(r=>r.kind==='question'), choice=q.actions.find(b=>b.text==='Reply with results'), more=q.actions.find(b=>b.text==='⋯');
   if(!choice||!more||Math.abs(choice.top-more.top)>1||Math.abs(choice.bottom-more.bottom)>1)failures.push(`${width} ${theme}: More and reply boxes differ ${JSON.stringify(q.actions)}`);
   await ev(`(()=>{const rows=document.querySelectorAll('#action-line-fixture .ir-question');rows[1].querySelector('.ir-choices .btn').click();rows[1].querySelector('.ir-more').click();})()`);
   assert.equal(await ev(`window.__ownedClicks`),1,'view-owned direct choice listener survives');
   await waitFor(`document.querySelectorAll('#action-line-fixture .ir-question')[1].querySelector('.ir-more').getAttribute('aria-expanded')==='true'`,'shared More still delegates outside the owned control subtree');
   await ev(`import((window.__coralStatic||'/static/')+'menu_button.js').then(m=>m.closeMenus()).then(()=>document.activeElement?.blur())`);
   if(width===1280)for(const r of read.filter(r=>r.kind!=='question')){const a=r.actions[0];if(a&&a.top-r.meta.top>8)failures.push(`${width} ${theme}: ${r.kind} meta/action gap ${a.top-r.meta.top}>8`);}
   const owned=read.filter(r=>r.kind==='question')[1];if(owned){const bs=owned.actions;if(Math.abs(bs[0].top-bs.at(-1).top)>1||Math.abs(bs[0].bottom-bs.at(-1).bottom)>1)failures.push(`${width} ${theme}: owned choices differ ${JSON.stringify(bs)}`);}
   if(width===1280){const controls=read.flatMap(r=>r.actions);if(!controls.every(b=>b.gap==='6px'))failures.push('action groups must use one 6px gap');if(!controls.every(b=>Math.abs(b.height-32)<=1))failures.push(`uniform desktop height: ${JSON.stringify(controls)}`);const edges=read.map(r=>r.actions.at(-1)?.right).filter(x=>x!=null);if(Math.max(...edges)-Math.min(...edges)>1)failures.push(`one desktop action right edge: ${JSON.stringify(edges)}`);if(!controls.filter(b=>!b.icon).every(b=>b.padding==='9px'))failures.push('worded action padding must be 9px');}
   if(read.some(r=>r.row.left<0||r.row.right>width))failures.push(`${width} ${theme}: row outside viewport`);
   if(width===1280){await ev(`document.documentElement.style.fontSize='32px';${framesJs(3)}`);assert.equal(await ev(`[...document.querySelectorAll('#action-line-fixture .ir-list')].every(n=>n.scrollWidth<=n.clientWidth+1)`),true,'200% text: fixed-size icons and worded actions fit without pushing the list sideways');await ev(`document.documentElement.style.fontSize='';${framesJs(3)}`);}
   if(process.env.CORAL_SCREENSHOT_DIR){fs.mkdirSync(process.env.CORAL_SCREENSHOT_DIR,{recursive:true});fs.writeFileSync(`${process.env.CORAL_SCREENSHOT_DIR}/action-line-${width}-${theme}.png`,Buffer.from((await Page.captureScreenshot({format:'png'})).data,'base64'));}
  }
  assert.deepEqual(failures,[]);console.log('PASS shared action lines: question, goal, task, item and agent at both widths/themes');
 }finally{await client.close();}
})().catch(e=>{console.error(e);process.exit(1)});
