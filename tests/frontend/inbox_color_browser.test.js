// #24168: approved icon/status meanings through the real Needs ledger and shared row builders.
const assert=require('node:assert/strict');
const {connect}=require('./agent_view_harness');
const {BASE}=require('./test_base');
const {coralReady,framesJs}=require('./helpers/wait');
(async()=>{const {client,Page,Emulation,ev,PRELOAD,install}=await connect();const shot=require('./helpers/scene_shots')(Page,'inbox-color');try{
await Page.enable();await Page.addScriptToEvaluateOnNewDocument({source:PRELOAD});
for(const width of [1280,390]){
await Emulation.setDeviceMetricsOverride({width,height:1000,deviceScaleFactor:1,mobile:width===390});
await Page.navigate({url:BASE+'/'});await Page.loadEventFired();await install();await coralReady(ev);
await ev(`(async()=>{
const S=window.__coralStatic||'/static/',R=await import(S+'inbox_row.js'),N=await import(S+'needs_ledger.js'),NF=await import(S+'needs_filters.js');
const at=new Date().toISOString(),run=()=>{},el=(t,c,s)=>Object.assign(document.createElement(t),{className:c||'',textContent:s||''});
const rows=[{key:'file',review:{name:'test-spread-design-note.md',media_type:'text/markdown',version:1},fresh:true},{key:'question',waiting_kind:'question',words:'A new read-only token is needed tonight'},{key:'permission',waiting_kind:'permission',words:'Wants to run: npm install',fresh:true},{key:'plan',waiting_kind:'proposal',words:'Plan: split the release gate into two runs'},{key:'goal',waiting_kind:'goal_done',goalDone:{id:157},words:'windows-tests is green on main'},{key:'run',waiting_kind:'run',words:'Run failed: browser suites'}].map(x=>({...x,waiting_since:at}));
const cfg={rows,state:{selected:new Set()},keyOf:r=>r.key,about:()=>({}),unread:r=>!!r.fresh,name:r=>r.words||'Frontend Dev',words:r=>r.words||'',actions:()=>null,open:run,agentLink:()=>el('span','','Orchestrator'),goalLink:()=>null,taskLink:()=>null,bulkActions:[],eligible:()=>true,decidedFile:()=>false,fileQuestion:()=> 'Is this the right design?',quoteFileQuestion:()=>true,contextNote:()=>'',wholeAsk:()=>null,kindIcon:NF.kindIcon,agentRef:()=>({name:'Orchestrator'}),teamRef:()=>({text:'coral-go-team'}),server:()=>'',readQuestion:run};
const box=el('main');box.id='colour-build';box.style.cssText='position:fixed;inset:0;z-index:99999;overflow:auto;background:var(--bg-primary);padding:12px';
box.append(el('h2','','Needs you'),N.needsLedger(cfg).el);
const list=R.rowList({label:'Other Inbox rows'});for(const [key,kind,file,text,tone] of [['waiting','item','doc','Sent back','purple'],['review','task',null,'In review','purple'],['approved','item','html','Approved','green'],['answered','question',null,'Replied','green'],['denied','item','html','Denied','red'],['saved','item','message','Done','neutral']])list.append(R.rowOf({key,kind,file,title:key==='waiting'?'promo-film-cut-7.mp4':key,context:['Same meaning across Inbox views'],status:{text,tone},agent:{name:'Frontend Dev'},team:{text:'coral-go-team'},time:{at}}).row);
box.append(el('h2','','Waiting on agents · Done · Activity'),list);document.body.append(box);return true;
})()`);
for(const theme of ['dark','light']){
await ev(`document.documentElement.dataset.theme='${theme}';document.getAnimations().filter(a=>a instanceof CSSTransition).forEach(a=>a.finish());document.fonts.ready`);await ev(framesJs(3));
const rows=await ev(`(()=>{const box=document.querySelector('#colour-build');return [...box.querySelectorAll('.ir-row')].map(r=>({key:r.dataset.needsKey||r.dataset.rowKey,icon:r.querySelector('.ir-kind').className,status:[...r.querySelectorAll('.ir-status .chip')].map(c=>({text:c.textContent,cls:c.className})),title:getComputedStyle(r.querySelector('.ir-title')).color}));})()`);
for(const [key,tone] of [['file','blue'],['question','amber'],['permission','amber'],['plan','purple'],['goal','purple'],['run','red']])assert.match(rows.find(r=>r.key===key).icon,new RegExp('ir-tone-'+tone),theme+' '+key+' icon');
assert.equal(await ev(`document.querySelector('[data-needs-key=goal] .nl-other-text')?.textContent || ''`),'','goal title is not repeated in the body');
assert.ok(rows.find(r=>r.key==='question').status.some(c=>c.text==='Waiting'&&c.cls.includes('amber')));
assert.ok(rows.find(r=>r.key==='file').status.some(c=>c.text==='To review'&&c.cls.includes('blue')));
const ratios=await ev(`(()=>{
const nums=s=>s.match(/[\\d.]+/g).map(Number),over=(a,b)=>{const k=a[3]??1;return a.slice(0,3).map((v,i)=>v*k+b[i]*(1-k)).concat(1)},lum=a=>a.slice(0,3).map(v=>v/255).map(v=>v<=.04045?v/12.92:((v+.055)/1.055)**2.4).reduce((s,v,i)=>s+v*[.2126,.7152,.0722][i],0),bg=e=>{const chain=[];for(;e;e=e.parentElement)chain.push(nums(getComputedStyle(e).backgroundColor));return chain.reverse().reduce((b,a)=>over(a,b),[255,255,255,1])},ratio=(a,b)=>(Math.max(lum(a),lum(b))+.05)/(Math.min(lum(a),lum(b))+.05);
const out=[];for(const tone of ['blue','amber','purple','green','red','neutral']){const row=document.querySelector('#colour-build .ir-row'),i=document.createElement('span'),c=document.createElement('span');i.className='ir-kind ir-tone-'+tone;i.textContent='●';c.className='chip ir-tone-'+tone;c.textContent='Status';row.append(i,c);out.push({tone,icon:ratio(nums(getComputedStyle(i).color),bg(i)),chip:ratio(nums(getComputedStyle(c).color),bg(c))});i.remove();c.remove();}return out;
})()`);
for(const r of ratios)assert.ok(r.icon>=4.5&&r.chip>=4.5,theme+' '+JSON.stringify(r));console.log(theme,width,JSON.stringify(ratios));
await ev(`document.querySelector('#colour-build').scrollTop=0`);await shot(width+'-'+theme);
await ev(`document.querySelector('#colour-build .needs-ledger').hidden=true;document.querySelector('#colour-build h2').hidden=true;document.querySelector('#colour-build').scrollTop=0`);await shot('other-views-'+width+'-'+theme);await ev(`document.querySelector('#colour-build .needs-ledger').hidden=false;document.querySelector('#colour-build h2').hidden=false`);
}
}
console.log('PASS Inbox icon meanings and six tone contrasts in both themes, desktop and phone');
}finally{await client.close();}})().catch(e=>{console.error(e);process.exitCode=1;});
