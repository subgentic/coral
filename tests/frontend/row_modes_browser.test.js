// #24205: one row model/DOM, two arrangements; the root chooses, phones stay Normal.
const assert=require('node:assert/strict');
const {connect}=require('./agent_view_harness');const {BASE}=require('./test_base');const {coralReady,framesJs}=require('./helpers/wait');
(async()=>{const {client,Page,Emulation,ev,PRELOAD,install}=await connect();const shot=require('./helpers/scene_shots')(Page,'row-modes');try{
 await Page.enable();await Page.addScriptToEvaluateOnNewDocument({source:PRELOAD});
 for(const width of [1280,390,844]){
  await Emulation.setDeviceMetricsOverride({width,height:width===844?390:900,deviceScaleFactor:1,mobile:width!==1280});await Emulation.setTouchEmulationEnabled({enabled:width!==1280});await Page.navigate({url:BASE+'/'});await Page.loadEventFired();await install();await coralReady(ev);
  await ev(`(async()=>{const S=window.__coralStatic||'/static/',R=await import(S+'inbox_row.js'),DT=await import(S+'data_table.js');window.__rowLib=R;window.__opens=0;window.__sorts=0;
   const columns=[{key:'name',label:'Goal',width:'minmax(0,1fr)',sort:true},{key:'status',label:'Status',width:'110px',sort:true},{key:'progress',label:'Tasks',width:'120px'},{key:'review',label:'To review',width:'80px'},{key:'team',label:'Team',width:'140px'},{key:'age',label:'Age',width:'64px',normal:false},{key:'updated',label:'Updated',width:'70px'}],modes={columns};
   const box=document.createElement('main');box.id='mode-build';box.style.cssText='position:fixed;inset:0;z-index:99999;overflow:auto;padding:16px;background:var(--bg-primary)';const h=document.createElement('h2');h.textContent='Shared row library';box.append(h);
   const list=R.rowList({label:'Goal modes',modes,select:true});window.__modeList=list;list.append(R.rowHeader({columns,modes,onSort:()=>window.__sorts++}));
   const titles=['Inbox rows open and actions answer at once','v2.1.23 new-UI release fixes (rc7 onward)','A new user gets from first launch to a working agent without detours'];
   titles.forEach((title,i)=>list.append(R.rowOf({kind:'goal',key:'g'+i,id:[364,345,356][i],title,context:['Done when: Every Inbox row opens in place and each action answers in under 100 ms'],progress:{done:47,total:55},cols:[{key:'review',text:i===1?'1 to review':'—'},{key:'age',text:'1 d'}],team:{text:'coral-go-team'},agent:{name:'Orchestrator'},status:{text:'Active',tone:'blue'},time:{label:'now'},select:{checked:i===1},actions:[{label:'Open',run:()=>window.__opens++},{label:'Add task',run:()=>window.__opens++}],more:[{label:'Details',run:()=>{}}],open:{run:()=>window.__opens++}},{modes}).row));box.append(list);
   const num=DT.dataTable({label:'Numeric table stays a table',rows:[{id:'n',cost:12}],rowKey:r=>r.id,columns:[{key:'cost',label:'Cost',field:'cost',numeric:true}]});num.el.id='number-table';box.append(num.el);document.body.append(box);window.__first=list.querySelector('.ir-row');window.__focus=window.__first.querySelector('.ir-name');window.__check=list.querySelector('[data-row-key=g1] input');window.__numberHeight=num.el.getBoundingClientRect().height;
  })()`);
  for(const theme of ['dark','light']){
   await ev(`document.documentElement.dataset.theme='${theme}';document.fonts.ready`);
   await ev(`delete document.documentElement.dataset.rowSize`);await ev(framesJs(3));
   assert.equal(await ev('window.__modeList.rowSize'),'normal');
   const normal=await ev(`(()=>{const r=window.__first,a=r.querySelector('.ir-actions').getBoundingClientRect(),t=r.querySelector('.ir-title').getBoundingClientRect();return {height:r.getBoundingClientRect().height,actionTop:a.top,titleBottom:t.bottom};})()`);
   if(width===1280)assert.ok(normal.actionTop>=normal.titleBottom,'Normal actions sit below title');
   if(width===1280){const p=await ev(`(()=>{const r=document.querySelector('[data-row-key=g1]').getBoundingClientRect();return {x:r.left+200,y:r.top+20};})()`);await client.Input.dispatchMouseEvent({type:'mouseMoved',...p});}
   await shot(width+'-'+theme+'-normal');
   await ev(`window.__focus.focus();document.documentElement.dataset.rowSize='compact'`);await ev(framesJs(3));
   const compact=await ev(`(()=>{const r=window.__first;return {height:r.getBoundingClientRect().height,same:r===document.querySelector('#mode-build .ir-row'),focus:document.activeElement===window.__focus,checked:window.__check.checked,context:[...r.querySelectorAll('.ir-context')].some(n=>getComputedStyle(n).display!=='none'),number:document.querySelector('#number-table').getBoundingClientRect().height,header:getComputedStyle(document.querySelector('.ir-mode-head')).display};})()`);
   assert.ok(compact.same&&compact.focus&&compact.checked,'same nodes, focus and selection');
   assert.equal(await ev('window.__modeList.rowSize'),width!==1280?'normal':'compact');
   if(width===1280){assert.ok(compact.height>=38&&compact.height<normal.height,JSON.stringify({normal,compact}));assert.equal(compact.context,false);assert.ok(await ev(`(()=>[...document.querySelectorAll('#mode-build .ir-row')].every(r=>{const a=r.querySelector('.ir-actions').getBoundingClientRect(),b=r.getBoundingClientRect();return a.top>=b.top-1&&a.bottom<=b.bottom+1;}))()`),'Compact actions stay inside their own row');assert.equal(compact.header,'grid');await ev(`document.querySelector('.ir-mode-head [data-ir-ctl="sort:name"]').click()`);assert.ok(await ev('window.__sorts>0'));}
   else {assert.equal(compact.height,normal.height);assert.equal(compact.header,'none');assert.ok(compact.context);assert.equal(await ev(`getComputedStyle(window.__first.querySelector('.ir-id')).marginLeft`),'6px','phone number has a visible gap');}
   assert.equal(await ev('document.documentElement.dataset.rowSize'),'compact','phone keeps the desktop preference');
   assert.equal(compact.number,await ev('window.__numberHeight'),'number table geometry unchanged');await ev(`document.activeElement.blur()`);await shot(width+'-'+theme+'-compact');
   await ev(`document.documentElement.dataset.rowSize='normal';window.__first.querySelector('[data-ir-ctl="act:0"]')?.click()`);if(width===1280)assert.ok(await ev('window.__opens>0'),'action listener survives');
  }
 }
 console.log('PASS row modes: root, Normal default, same parts/focus/selection, sorting/actions, phone and numeric exception');
}finally{await client.close();}})().catch(e=>{console.error(e);process.exitCode=1;});
