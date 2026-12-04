// #12996: latest-version uploader attribution on desktop and the phone's second line.
const assert=require('node:assert/strict'),fs=require('node:fs');
const {connect}=require('./agent_view_harness');
const {coralReady,framesJs}=require('./helpers/wait');
const BASE=require('./test_base').BASE;
(async()=>{
 const {client,Page,Emulation,ev,waitFor,PRELOAD,install}=await connect();const failures=[];
 const check=(ok,msg)=>{if(!ok)failures.push(msg);};
 const shot=async name=>{const d=process.env.CORAL_SCREENSHOT_DIR;if(!d)return;fs.mkdirSync(d,{recursive:true});fs.writeFileSync(`${d}/${name}.png`,Buffer.from((await Page.captureScreenshot({format:'png'})).data,'base64'));};
 try{
  await Page.enable();await Page.addScriptToEvaluateOnNewDocument({source:PRELOAD + require('./helpers/row_mode_fixture').COMPACT});
  for(const width of [1280,390]){
   await Emulation.setDeviceMetricsOverride({width,height:844,deviceScaleFactor:1,mobile:width===390});await Emulation.setTouchEmulationEnabled({enabled:width===390});
   await Page.navigate({url:BASE+'/'});await Page.loadEventFired();await install();await coralReady(ev);
   await ev(`(()=>{const real=window.fetch,json=b=>Promise.resolve(new Response(JSON.stringify(b),{headers:{'content-type':'application/json'}}));window.__artifactRequests=[];
    const fields=[{name:'Agent role.txt',uploader:'Ada',role:'Release Engineering Lead',version:2,versions:2},{name:'Agent name.txt',uploader:'Zed'},{name:'Operator upload.txt',uploaded_by:'owner',owner_kind:'operator'},{name:'Old record.txt',owner_kind:'operator'}];
    window.__artifactRows=fields.map((f,i)=>({...f,id:String(i+1).repeat(64),board_id:'team-a',team:'Release team',media_type:'text/plain',size:42,created_at:'2026-11-03T00:00:00Z',available:true,source:'upload',uri:'coral://artifacts/'+String(i+1).repeat(64)}));
    window.fetch=(url,o={})=>{const u=new URL(String(url),location.origin);if(u.pathname==='/api/team-artifacts'){const sort=u.searchParams.get('sort');window.__artifactRequests.push(sort);let rows=[...window.__artifactRows];if(/^uploader/.test(sort||'')){const who=r=>r.role||r.uploader||(r.uploaded_by==='owner'?'Operator':'');rows.sort((a,b)=>{const x=who(a),y=who(b);return !x?1:!y?-1:x.localeCompare(y)*(sort==='uploader_desc'?-1:1);});}return json({artifacts:rows,all:4,total:4,has_more:false,teams:[{board_id:'team-a',team:'Release team',all:4}]});}return real(url,o);};return true;})()`);
   await ev(`localStorage.removeItem('coral-team-artifacts-filters:@inbox');localStorage.removeItem('coral-artifact-table-sort');window.switchNavTab('hub-inbox');import((window.__coralStatic||'/static/')+'inbox_tab.js').then(m=>m.selectInboxTab('artifacts')).then(()=>true)`);
   await waitFor(`document.querySelectorAll('#group-table-view .ia-table .ir-row[data-key]').length===4`,'four attribution cases');
   for(const theme of ['dark','light']){
    await ev(`document.documentElement.setAttribute('data-theme','${theme}');true`);await ev(framesJs(2));
    const p=await ev(`(()=>{const box=document.querySelector('#group-table-view .ia-table'),h=box.querySelector('.ir-head [data-col=agent]');return {header:h?.textContent.trim(),headerShown:!!h&&h.getClientRects().length>0,rows:[...box.querySelectorAll('.ir-row[data-key]')].map(r=>{const cell=r.querySelector('[data-col=agent]'),agent=r.querySelector('button.ir-agent'),name=r.querySelector('.ir-name'),strip=r.querySelector('.ir-side');return {cut:!!cell&&cell.scrollWidth>cell.clientWidth,text:r.textContent,name:name?.textContent,by:agent?.querySelector('.ir-agent-name')?.textContent.trim()||agent?.title,title:agent?.title,accessible:agent?.getAttribute('aria-label'),line:strip?.getBoundingClientRect().top,titleBottom:name?.getBoundingClientRect().bottom};}),overflow:document.documentElement.scrollWidth>innerWidth+1};})()`);
    const at=`${width} ${theme}: `;
    check(width===390?!p.headerShown:p.header?.startsWith('By'),at+'desktop Uploaded by column / phone has no new column');
    for(const [name,label] of [['Agent role.txt','Release Engineering Lead'],['Agent name.txt','Zed'],['Operator upload.txt','Operator'],['Old record.txt','—']]){
     const r=p.rows.find(r=>r.name?.includes(name));check(r?.by===label,at+name+' attribution '+JSON.stringify(r));check(r?.accessible==='Open '+label,at+name+' attribution remains accessible in the shared agent slot');
     if(width===1280)check(!r?.cut||r?.title===label,at+name+' full title while cut');
     else check(!p.headerShown,at+name+' phone keeps Normal without a table header');
    }
    check(!p.overflow,at+'no horizontal overflow');await shot(`uploader-${width}-${theme}`);
   }
   if(width===1280){
    for(const [word,expected] of [['uploader',['Operator','Release Engineering Lead','Zed','—']],['uploader_desc',['Zed','Release Engineering Lead','Operator','—']]]){
     await ev(`window.__artifactRequests=[];document.querySelector('.ir-head [data-ir-ctl="sort:agent"]').click();true`);
     await waitFor(`window.__artifactRequests.includes('${word}')`,'server uploader sort '+word);
     await waitFor(`document.querySelector('.ir-head [data-col=agent] button').getAttribute('aria-label')?.split(', ').at(-1)==='${word==='uploader'?'ascending':'descending'}'`,'uploader header sort applied');
     await waitFor(`document.querySelector('.ia-table .ir-row[data-key] .ir-agent')?.title===${JSON.stringify(expected[0])}`,'server-sorted rows rendered '+word);
     const order=await ev(`[...document.querySelectorAll('.ia-table .ir-row[data-key] .ir-agent')].map(n=>n.title)`);
     check(JSON.stringify(order)===JSON.stringify(expected),'uploader header applies full server '+word+': '+JSON.stringify(order));
    }
   }
  }
  assert.deepEqual(failures,[],failures.join('\n'));console.log('PASS artifacts_uploader_browser');
 }finally{await client.close();}
})().catch(e=>{console.error(e);process.exit(1);});
