// #24169: all artifact table consumers share file-type icons and the Inbox palette. Task #24228: every other file icon too (Activity rows and its file dialog, Saved, a goal's files, Needs you).
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const { BASE } = require('./test_base');
const { coralReady, framesJs } = require('./helpers/wait');
(async () => {
 const {client,Page,Emulation,ev,PRELOAD,install}=await connect();
 const shot=require('./helpers/scene_shots')(Page,'artifact-icon-color');
 try {
  await Page.enable();await Page.addScriptToEvaluateOnNewDocument({source:PRELOAD});
  for(const width of [1280,390]) {
   await Emulation.setDeviceMetricsOverride({width,height:3000,deviceScaleFactor:1,mobile:width===390});
   await Page.navigate({url:BASE+'/'});await Page.loadEventFired();await install();await coralReady(ev);
   await ev(`(async()=>{
    const S=window.__coralStatic||'/static/',{artifactTable}=await import(S+'artifact_table.js'),{artifactTypeTone}=await import(S+'artifact_icon_kind.js'),{artifactsTable}=await import(S+'inbox_artifacts_table.js'),Tags=await import(S+'artifact_tags.js');
    const rows=[['Review draft.md',['for review'],'blue'],['Approved notes.txt',['approved'],'blue'],['Denied document.docx',['denied'],'blue'],['Review picture.png',['for review'],'purple'],['Approved picture.jpg',['approved'],'purple'],['Plain image.svg',[],'purple'],['Budget.csv',[],'amber'],['Demo.mp4',['approved'],'red'],['Narration.mp3',[],'green'],['Unknown.bin',[],'neutral']].map(([name,tags,tone],i)=>({id:String(i+1).repeat(64),name,tags,tone,media_type:({md:'text/markdown',txt:'text/plain',docx:'application/vnd.openxmlformats-officedocument.wordprocessingml.document',png:'image/png',jpg:'image/jpeg',svg:'image/svg+xml',csv:'text/csv',mp4:'video/mp4',mp3:'audio/mpeg'})[name.split('.').pop()]||'application/octet-stream',size:1200,created_at:'2026-12-04T00:00:00Z'}));
    window.__artifactTones=rows.map(r=>[r.tone,artifactTypeTone(r)]);
    const box=document.createElement('main');box.id='artifact-colors';box.style.cssText='position:fixed;inset:0;z-index:99999;overflow:auto;padding:16px;background:var(--bg-primary)';
    for(const label of ['Team Artifacts','Goal Artifacts']) {const h=document.createElement('h2');h.textContent=label;box.append(h,artifactsTable({label,rows,state:{selected:new Set(),rowCache:new Map()},selectable:{contextKey:label,canSelect:()=>true,onChange:()=>{},actions:[]},rowKey:r=>r.id,open:()=>{},noTeam:true,noGoal:true,placeOf:()=>'',statusOf:r=>Tags.reviewWords(r.tags,r.review),copy:()=>{},download:()=>{},starRun:()=>{}}).el);
    }
    {const h=document.createElement('h2');h.textContent='Agent / Task artifact table';box.append(h,artifactTable({label:'Agent artifacts',rows}).el);}
    const L=await import(S+'activity_ledger.js'),A=await import(S+'inbox_activity.js'),I=await import(S+'inbox_row.js'),SL=await import(S+'saved_ledger.js'),G=await import(S+'goal_ledger_rows.js'),N=await import(S+'needs_filters.js');
    const site=(label,nodes)=>{const h=document.createElement('h2');h.textContent=label;const list=document.createElement('section');list.className='ir-list';list.dataset.site=label;list.append(...nodes);box.append(h,list);return list;};
    const x={parts:A.partsOf,opens:()=>false,openRow:()=>{},moreFor:()=>[],fromWords:()=>'',keyOf:r=>'a'+r.id,agentName:()=>''};
    site('Activity',rows.map(r=>I.rowOf(L.toRow({id:r.id,action:'file_review',item_kind:'file',title:r.name,team:'local/t',at:r.created_at},x)).row));
    site('Saved',rows.map(r=>I.rowOf(SL.toRow({kind:'file',key:r.id,name:r.name,media:r.media_type,open:()=>{},more:[]})).row));
    site('Goal artifacts',G.subjectModels(rows,[],{team:'local/t',stateOf:()=>'shared',openFile:()=>{},fileContext:()=>({})}).map(m=>I.rowOf(m).row));
    site('Needs you',rows.map(r=>{const w=document.createElement('span');w.dataset.name=r.name;w.append(N.kindIcon({waiting_kind:'review',review:r}));return w;}));
    document.body.append(box);
   })()`);
   assert.ok((await ev('window.__artifactTones')).every(([expected,actual])=>expected===actual));
   for(const theme of ['dark','light']) {
    await ev(`document.documentElement.dataset.theme='${theme}';document.getAnimations().filter(a=>a instanceof CSSTransition).forEach(a=>a.finish());document.fonts.ready`);await ev(framesJs(3));
    const checks=await ev(`(()=>{
     const nums=s=>s.match(/[\\d.]+/g).map(Number),over=(a,b)=>{const k=a[3]??1;return a.slice(0,3).map((v,i)=>v*k+b[i]*(1-k)).concat(1)},lum=a=>a.slice(0,3).map(v=>v/255).map(v=>v<=.04045?v/12.92:((v+.055)/1.055)**2.4).reduce((s,v,i)=>s+v*[.2126,.7152,.0722][i],0),bg=e=>{const chain=[];for(;e;e=e.parentElement)chain.push(nums(getComputedStyle(e).backgroundColor));return chain.reverse().reduce((b,a)=>over(a,b),[255,255,255,1])},ratio=(a,b)=>(Math.max(lum(a),lum(b))+.05)/(Math.min(lum(a),lum(b))+.05);
     const names=${JSON.stringify(['Review draft.md','Approved notes.txt','Denied document.docx','Review picture.png','Approved picture.jpg','Plain image.svg','Budget.csv','Demo.mp4','Narration.mp3','Unknown.bin'])},tones=['blue','blue','blue','purple','purple','purple','amber','red','green','neutral'];
     return [...document.querySelectorAll('#artifact-colors :is(.artifact-thumbnail, .ir-kind)')].map(i=>{const path=i.querySelector('[stroke]:not([stroke=none])'),holder=i.closest('[data-name]')||i.closest('.ir-row, tr'),n=names.findIndex(n=>holder.dataset.name===n||holder.dataset.filename===n||holder.textContent.includes(n)),site=i.closest('[data-site]')?.dataset.site||i.closest('#artifact-colors > *')?.getAttribute('aria-label')||'table',ink=path?getComputedStyle(path).stroke:getComputedStyle(i).color;return {site,name:names[n],want:tones[n],cls:i.className,ratio:ratio(nums(ink),bg(i)),color:getComputedStyle(i).color,ink};});
    })()`);
    const at=site=>checks.filter(c=>c.site===site).length;
    for(const s of ['Activity','Saved','Goal artifacts','Needs you'])assert.equal(at(s),10,theme+' '+s+' draws a file icon per file');
    assert.equal(checks.length,70,theme+' '+checks.length);for(const c of checks){assert.ok(c.want&&c.cls.split(' ').includes('ir-tone-'+c.want),theme+' tone '+JSON.stringify(c));assert.equal(c.ink,c.color,theme+' ink '+JSON.stringify(c));assert.ok(c.ratio>=4.5,theme+' '+JSON.stringify(c));}
    const dlg=await ev(`(async()=>{const D=await import((window.__coralStatic||'/static/')+'activity_file_dialog.js'),out=[];for(const name of ['Review draft.md','Review picture.png','Budget.csv','Demo.mp4','Narration.mp3','Unknown.bin']){D.openFileDecision({title:name,action:'approve',team:'local/t',at:'2026-12-04T00:00:00Z'});const d=[...document.querySelectorAll('dialog.activity-file-dialog')].pop(),t=d.querySelector('.al-tile-file');out.push([name,t.className,getComputedStyle(t).color]);d.close();d.remove();}return out;})()`);
    assert.deepEqual(dlg.map(([n,c])=>[n,c.match(/ir-tone-(\w+)/)?.[1]]),[['Review draft.md','blue'],['Review picture.png','purple'],['Budget.csv','amber'],['Demo.mp4','red'],['Narration.mp3','green'],['Unknown.bin','neutral']],theme+' Activity file dialog');assert.equal(new Set(dlg.map(d=>d[2])).size,6,theme+' six colors in the Activity file dialog');
    await shot(width+'-'+theme+'-after');
    // Reconstruct the prior decorative artwork from its unchanged SVG attributes, for comparison.
    await ev(`document.querySelectorAll('#artifact-colors .ir-kind').forEach(i=>i.style.setProperty('--ir-tone','var(--link-text)'));document.querySelectorAll('#artifact-colors .artifact-name-icon svg [stroke], #artifact-colors .artifact-name-icon svg [fill]').forEach(p=>{for(const a of ['stroke','fill'])if(p.hasAttribute(a))p.style[a]=p.getAttribute(a);})`);
    await shot(width+'-'+theme+'-before');
    await ev(`document.querySelectorAll('#artifact-colors .ir-kind').forEach(i=>i.style.removeProperty('--ir-tone'));document.querySelectorAll('#artifact-colors .artifact-name-icon svg [style]').forEach(p=>p.removeAttribute('style'))`);
   }
  }
  console.log('PASS artifact file-type tones and AA contrast on every file icon (tables, Activity and its dialog, Saved, goal files, Needs you), 1280/390, both themes');
 }finally{await client.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
