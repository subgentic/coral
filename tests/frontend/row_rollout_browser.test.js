// #24237: native table modes keep their real cells, interactions and selection.
const assert=require('node:assert/strict');
const {connect}=require('./agent_view_harness');const {BASE}=require('./test_base');
const {coralReady,framesJs}=require('./helpers/wait');
(async()=>{const {client,Page,Emulation,ev,waitFor,PRELOAD,install}=await connect();const shot=require('./helpers/scene_shots')(Page,'row-rollout');try{
 await Page.enable();await Page.addScriptToEvaluateOnNewDocument({source:PRELOAD});
 if(process.env.CORAL_ROW_BEFORE==='1'){await require('./helpers/row_rollout_pages')({client,Page,Emulation,ev,waitFor,install});return;}
 for(const width of [1280,390]){
  await Emulation.setDeviceMetricsOverride({width,height:900,deviceScaleFactor:1,mobile:width===390});await Emulation.setTouchEmulationEnabled({enabled:width===390});
  await Page.navigate({url:BASE+'/'});await Page.loadEventFired();await install();await coralReady(ev);
  await ev(`(async()=>{const S=window.__coralStatic||'/static/',DT=await import(S+'data_table.js'),TV=await import(S+'tasks_view.js');window.__opened=[];const box=document.createElement('main');box.id='rollout';box.style.cssText='position:fixed;inset:0;z-index:999999;overflow:auto;padding:20px;background:var(--bg-primary)';
   const h=document.createElement('h1');h.textContent='Tasks';box.append(h);
   window.__taskState=DT.tableState();const rows=[{id:41,title:'Ship the new shared row modes',status:'in_progress',assigned_to:'Frontend Dev',goal_id:364,updated_at:'2026-12-05T03:00:00Z'},{id:42,title:'Review the keyboard and phone layouts',status:'review_pending',assigned_to:'QA Engineer',goal_id:364,updated_at:'2026-12-05T02:00:00Z'}];
   const t=TV.tasksTable('team',rows,{state:window.__taskState,ctx:{goalTitleOf:()=> 'Consistent list rows',goalLink:(id,run)=>DT.link('Goal #'+id,run),openGoal:()=>window.__opened.push('goal')},selectable:{contextKey:'rollout',actions:[]},open:r=>window.__opened.push(r.id)});window.__taskTable=t;box.append(t.el);
   const sc=document.createElement('div');sc.id='mode-scroll';sc.style.cssText='height:200px;overflow:auto;margin-top:16px';
   const extra=DT.dataTable({rowModes:'item',label:'Scroll proof',rowKey:r=>r.id,rows:Array.from({length:40},(_,i)=>({id:i,title:'Follow-up '+i})),groupBy:()=>({key:'scroll-proof',label:'Follow-ups',open:true,onToggle:()=>window.__opened.push('fold')}),columns:[{key:'name',label:'Name',primary:true,width:'grow',field:'title'},{key:'status',label:'Status',cell:()=>DT.chip('Ready')}]});sc.append(extra.el);box.append(sc);
   const nums=DT.dataTable({rowModes:'numeric',label:'Numbers keep columns',rowKey:r=>r.id,rows:[{id:1,name:'Release checks',cost:12.5}],columns:[{key:'name',label:'Name',primary:true,field:'name'},{key:'cost',label:'Cost',numeric:true,field:'cost'}]});nums.el.id='numeric-proof';box.append(nums.el);const LM=await import(S+'list_row_modes.js'),M=LM.withRowModes(['name','status','updated']),list=M.rowList({label:'Versioned item'});list.id='shared-proof';list.append(M.rowOf({kind:'item',key:'versioned',title:'A versioned release draft',version:'v3',status:{text:'Ready',tone:'green'}}).row);box.append(list);document.body.append(box);window.__first=t.el.querySelector('.dt-row');window.__title=window.__first.querySelector('.dt-primary');window.__check=window.__first.querySelector('input');})()`);
  await waitFor(`!!document.querySelector('.dt-row-modes .ir-native-title > .ir-kind')&&!!document.querySelector('.dt-number-modes')`,'native adapter mounted');
  for(const theme of ['dark','light']){
   await ev(`document.documentElement.dataset.theme='${theme}';document.documentElement.dataset.rowSize='normal'`);await ev(framesJs(3));
   const sharedBefore=await ev(`document.querySelector('#shared-proof .ir-row').getBoundingClientRect().height`);
   const before=await ev(`window.__first.getBoundingClientRect().height`);assert.ok(before>=70,'Normal has a readable second line');
   await ev(`window.__check.click();window.__title.focus()`);await shot(width+'-'+theme+'-normal');
   await ev(`document.documentElement.dataset.rowSize='compact'`);await ev(framesJs(3));
   assert.ok(await ev(`window.__first===window.__taskTable.el.querySelector('.dt-row')&&window.__title===window.__first.querySelector('.dt-primary')&&document.activeElement===window.__title&&window.__check.checked`),'same row, title, focus and selection across mode switch');
   const after=await ev(`window.__first.getBoundingClientRect().height`);
   await require('./helpers/row_lines').oneLinePerRow(ev,'#rollout > .dt-row-modes .dt-row','shared native mode rows',assert,{min:2});
   if(width===1280)assert.ok(after>=38&&after<before,JSON.stringify({before,after}));else {assert.equal(after,before,'phone stays Normal');assert.equal(await ev(`document.querySelector('#shared-proof .ir-row').getBoundingClientRect().height`),sharedBefore,'a versioned shared item also stays Normal on a phone');}
   assert.ok(await ev(`document.querySelector('#rollout').scrollWidth<=innerWidth`),'page fits');await shot(width+'-'+theme+'-compact');
   await ev(`window.__title.click();window.__check.click()`);assert.equal(await ev('window.__opened.at(-1)'),41,'existing open listener works');
  }
  await ev(`window.showSettingsModal('general');document.querySelector('#rollout').style.zIndex='1';true`);await waitFor(`document.querySelectorAll('#settings-modal [data-key=row_size] [role=radio]').length===2`,'Appearance picker');
  assert.equal(await ev(`document.querySelectorAll('.row-size-toggle').length`),0,'no toolbar toggles');
  await ev(`document.querySelector('#settings-modal [data-row-choice=normal]').click()`);await ev(framesJs(3));
  const top=await ev(`(()=>{const s=document.getElementById('mode-scroll');s.scrollTop=500;const b=s.getBoundingClientRect();window.__anchor=[...s.querySelectorAll('.dt-row')].find(r=>r.getBoundingClientRect().top>=b.top);return window.__anchor.getBoundingClientRect().top})()`);
  await ev(`document.querySelector('#settings-modal [data-row-choice=compact]').click()`);await ev(framesJs(3));
  assert.ok(Math.abs(await ev('window.__anchor.getBoundingClientRect().top')-top)<1,'native table scroll anchor survives the actual Settings picker');
  assert.equal(await ev(`document.querySelector('#numeric-proof table').tagName`),'TABLE');assert.equal(await ev(`document.querySelector('#numeric-proof [data-key=cost]').textContent.trim()`),'Cost');assert.ok(await ev(`document.querySelector('#numeric-proof tbody').textContent.includes('12.5')`),'numeric figure kept');
  await ev(`document.querySelector('#mode-scroll .dt-group-toggle').click()`);assert.equal(await ev('window.__opened.at(-1)'),'fold','lazy group press handler is ready');
  assert.equal(await ev(`localStorage.getItem('coral-row-size')`),'compact');
 }
 if(process.env.CORAL_ROW_CAPTURE==='1')await require('./helpers/row_rollout_pages')({client,Page,Emulation,ev,waitFor,install});
 console.log('PASS native Tasks modes: same cells/focus/selection, original open, phone, Appearance-only picker');
}finally{await client.close();}})().catch(e=>{console.error(e);process.exitCode=1;});
