// #24206: the actual Appearance field and common toolbar controls share one saved root mode.
const assert=require('node:assert/strict');const {connect}=require('./agent_view_harness');const {BASE}=require('./test_base');const {coralReady,framesJs}=require('./helpers/wait');
(async()=>{const {client,Page,Emulation,ev,waitFor,PRELOAD,install}=await connect();const shot=require('./helpers/scene_shots')(Page,'row-size');try{
 await Page.enable();await Page.addScriptToEvaluateOnNewDocument({source:PRELOAD});await Page.addScriptToEvaluateOnNewDocument({source:`document.addEventListener('DOMContentLoaded',()=>window.__rowAtReady=document.documentElement.getAttribute('data-row-size'));`});
 for(const width of [1280,390,844]){
  await Emulation.setDeviceMetricsOverride({width,height:width===844?390:900,deviceScaleFactor:1,mobile:width!==1280});await Emulation.setTouchEmulationEnabled({enabled:width!==1280});
  await Page.navigate({url:BASE+'/'});await Page.loadEventFired();await install();await coralReady(ev);
  await ev(`window.showSettingsModal('general');true`);await waitFor(`document.querySelectorAll('#settings-modal [data-key=row_size] [role=radio]').length===2`,'Row size in Appearance');
  assert.ok(await ev(`(()=>{const rows=[...document.querySelectorAll('#settings-general-rows .sv-row')].map(r=>r.dataset.key);return rows.indexOf('row_size')===rows.indexOf('text_size')+1;})()`));
  for(const theme of ['dark','light']){await ev(`document.documentElement.dataset.theme='${theme}';document.querySelector('#settings-theme').value='${theme}';document.querySelector('#settings-modal [data-row-choice=normal]').click()`);await ev(framesJs(3));await shot(width+'-'+theme+'-settings');}
  await ev(`document.querySelector('#settings-modal [data-row-choice=compact]').click();document.querySelector('#settings-modal').classList.remove('active');document.querySelector('#settings-modal').style.display='none';document.querySelector('#settings-modal').hidden=true;`);
  assert.equal(await ev(`localStorage.getItem('coral-row-size')`),'compact');
  await ev(`(async()=>{const S=window.__coralStatic||'/static/',R=await import(S+'inbox_row.js'),LB=await import(S+'list_bar.js'),TB=await import(S+'team_toolbar.js'),PH=await import(S+'page_header.js');window.__filterCalls=0;
   const box=document.createElement('main');box.id='row-size-build';box.style.cssText='position:fixed;inset:0;z-index:999999;overflow:auto;padding:16px;background:var(--bg-primary)';
   const model={EMPTY:{q:'',state:'',order:'name'},clean:f=>({...f}),chips:()=>[],isFiltered:f=>!!f.q,without:(f,k)=>({...f,[k]:''})};
   const bar=LB.buildListBar({idp:'row-size-test',noun:'row',label:'Row size fixture',searchLabel:'Search rows',placeholder:'Search rows',collapsible:true,fields:[{key:'state',id:'row-size-state',type:'select',label:'State',values:['','active'],labels:['All','Active']}],sorts:{values:['name','newest'],labels:['Name','Newest'],aria:'Order'},model},()=>window.__filterCalls++);bar.set({q:'kept search',state:'active',order:'name'},{matched:40,all:40});box.append(bar.node);window.__bar=bar;
   const other=TB.build({label:'Other rows',placeholder:'Other rows'});other.classList.add('gt-toolbar');const title=document.createElement('div');title.className='inbox-folder-head';title.textContent='Second list';other.prepend(title);PH.pageHeader(other,{idp:'row-size-second'});TB.adopt(other);PH.pageHeader(other,{idp:'row-size-second'});box.append(other);window.__other=other;
   const scroll=document.createElement('div');scroll.id='row-size-scroll';scroll.style.cssText='height:320px;overflow:auto;margin-top:16px';const modes={columns:[{key:'name',label:'Name',width:'minmax(0,1fr)'},{key:'status',label:'Status',width:'100px'},{key:'updated',label:'Updated',width:'70px'}]},list=R.rowList({label:'Rows',modes,select:true});
   for(let i=0;i<40;i++)list.append(R.rowOf({kind:'item',key:'r'+i,file:'doc',title:'Document '+i,context:['A detail line in Normal'],status:{text:'To review',tone:'blue'},time:{label:'now'},select:{checked:i===8},open:{run:()=>{}}},{modes}).row);scroll.append(list);box.append(scroll);document.body.append(box);window.__list=list;
  })()`);
  assert.equal(await ev(`document.querySelectorAll('#row-size-build .row-size-toggle').length`),2,'one toggle per toolbar despite multiple adopters');
  const visible=await ev(`[...document.querySelectorAll('#row-size-build .row-size-toggle')].every(g=>getComputedStyle(g).display!=='none')`);assert.equal(visible,width===1280);
  if(width===1280){assert.ok(await ev(`(()=>{const row=window.__bar.node.querySelector('.list-bar-search-row'),t=row.querySelector('.row-size-toggle').getBoundingClientRect(),f=row.querySelector('.list-bar-toggle').getBoundingClientRect();return t.right<=f.left+1;})()`),'toggle immediately left of Filters');}
  for(const theme of ['dark','light']){
   await ev(`document.documentElement.dataset.theme='${theme}';window.__bar.node.querySelector('[data-row-choice=normal]').click();document.querySelector('#row-size-scroll').scrollTop=500`);await ev(framesJs(3));
   const anchor=await ev(`(()=>{const s=document.querySelector('#row-size-scroll'),r=[...s.querySelectorAll('.ir-row')].find(r=>r.getBoundingClientRect().top>=s.getBoundingClientRect().top);window.__anchor=r;return r.getBoundingClientRect().top;})()`);
   await ev(`window.__other.querySelector('[data-row-choice=compact]').click()`);await ev(framesJs(3));
   assert.equal(await ev('window.__list.rowSize'),width===1280?'compact':'normal');assert.ok(Math.abs(await ev('window.__anchor.getBoundingClientRect().top')-anchor)<1,'same visible row anchor');
   assert.ok(await ev(`document.querySelector('#row-size-scroll [data-row-key=r8] input').checked`));
   assert.equal(await ev('window.__filterCalls'),0);assert.equal(await ev(`window.__bar.node.querySelector('input[type=search]').value`),'kept search');assert.equal(await ev(`document.querySelector('#row-size-state').value`),'active');
   assert.ok(await ev(`[...document.querySelectorAll('.row-size-control [data-row-choice=compact]')].every(b=>b.getAttribute('aria-checked')==='true')`));await shot(width+'-'+theme+'-toolbars');
  }
  if(width===1280){await ev(`window.__other.querySelector('[data-row-choice=compact]').focus()`);await client.Input.dispatchKeyEvent({type:'keyDown',key:'ArrowLeft'});await client.Input.dispatchKeyEvent({type:'keyUp',key:'ArrowLeft'});assert.equal(await ev(`document.activeElement.dataset.rowChoice`),'normal');assert.equal(await ev(`document.documentElement.dataset.rowSize`),'normal');
   await ev(`localStorage.setItem('coral-row-size','compact');window.dispatchEvent(new StorageEvent('storage',{key:'coral-row-size',newValue:'compact'}))`);assert.equal(await ev(`document.documentElement.dataset.rowSize`),'compact');
   await Page.reload();await Page.loadEventFired();await install();await coralReady(ev);assert.equal(await ev('window.__rowAtReady'),'compact','saved mode present at DOM ready after reload');
  }
 }
 console.log('PASS Row size Appearance, global toolbar sync/order/keyboard, storage and reload, scroll/filter/selection, phones hidden');
}finally{await client.close();}})().catch(e=>{console.error(e);process.exitCode=1;});
