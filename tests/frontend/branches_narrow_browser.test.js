// #24459: real Branches renderer at the dock minimum, including a crowded avatar stack.
const fs = require('node:fs');
const path = require('node:path');
const { connect } = require('./agent_view_harness');
const { coralReady, framesJs } = require('./helpers/wait');
const { BASE } = require('./test_base');
(async () => {
 const { client, Page, Emulation, ev, PRELOAD, install } = await connect();
 const failures = [];
 try {
  await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({source:PRELOAD});
  for (const mode of ['normal','compact']) for (const width of [1280,390,320]) for (const theme of ['dark','light']) {
   await Emulation.setDeviceMetricsOverride({width,height:900,deviceScaleFactor:1,mobile:width<768});
   const seed=await Page.addScriptToEvaluateOnNewDocument({source:`localStorage.setItem('coral-row-size','${mode}')`});
   await Page.navigate({url:BASE+'/'}); await Page.loadEventFired(); await Page.removeScriptToEvaluateOnNewDocument({identifier:seed.identifier}); await install(); await coralReady(ev);
   await ev(`(async()=>{
    document.documentElement.setAttribute('data-theme','${theme}');
    const root=window.__coralStatic||'/static/';
    const {state}=await import(root+'state.js');
    const {DOCK_MIN_WIDTH}=await import(root+'dock_resize.js');
    state.currentSession={type:'live',name:'narrow-worker',session_id:'narrow-worker',agent_type:'claude'};
    const old=window.fetch;
    window.fetch=(u,o)=>String(u).includes('/narrow-worker/branches')?Promise.resolve(new Response(JSON.stringify({available:true,found:true,remote:{host:'github.com',owner:'subgentic',name:'coral'},base:'--end-of-optionsorigin/main',worktrees:[{branch:'feature/a-very-long-branch-name-that-must-ellipsize-in-the-panel',head:'abc123',ahead:0,behind:1951,changed:0,untracked:0,agents:Array.from({length:64},(_,i)=>({session_id:'member-'+i,name:'Agent '+i,display_name:'Agent '+i}))}]}),{headers:{'Content-Type':'application/json'}})):old(u,o);
    const panel=document.getElementById('agentic-panel-branches');
    document.body.append(panel); panel.classList.add('active'); panel.hidden=false;
    panel.style.cssText='position:fixed;z-index:9999;right:0;top:100px;bottom:70px;display:block;box-sizing:border-box;background:var(--bg-secondary)';
    panel.style.width=Math.min(innerWidth,DOCK_MIN_WIDTH)+'px';
    await (await import(root+'branches_tab.js')).loadBranches();
   })()`);
   await ev(framesJs(3));
   const m=await ev(`(()=>{
    const p=document.getElementById('agentic-panel-branches'), row=p.querySelector('.branches-row'), c=row.querySelector('.ir-context'), name=row.querySelector('.ir-name'), cr=c.getBoundingClientRect(), rr=row.getBoundingClientRect();
    const clone=c.cloneNode(true), cs=getComputedStyle(row); clone.style.cssText='position:absolute;visibility:hidden;display:block;margin:0;max-width:none;grid-column:auto;width:'+(rr.width-parseFloat(cs.paddingLeft)-parseFloat(cs.paddingRight))+'px'; row.append(clone);
    const lh=parseFloat(getComputedStyle(c).lineHeight), expected=Math.round(clone.getBoundingClientRect().height/lh), actual=Math.round(cr.height/lh);clone.remove();
    const h=p.querySelector('.branches-heading'), stack=p.querySelector('.branches-stack'), nr=name.getBoundingClientRect(), status=row.querySelector('.ir-status'), sr=status.getBoundingClientRect();
    return {actual,expected,contextWidth:cr.width,nameWidth:nr.width,nowrap:getComputedStyle(name).whiteSpace,ellipsis:getComputedStyle(name).textOverflow==='ellipsis'&&getComputedStyle(name).display==='block', fits:p.scrollWidth<=p.clientWidth+1,headingFits:h.scrollWidth<=h.clientWidth+1,avatars:stack.children.length,stackFits:stack.getBoundingClientRect().right<=rr.right-8,statusVisible:sr.width>0&&sr.height>0&&getComputedStyle(status).visibility==='visible'};
   })()`);
   const ok=m.actual===m.expected && m.contextWidth>=120 && m.nameWidth>=40 && m.nowrap==='nowrap' && m.ellipsis && m.fits && m.headingFits && m.avatars===4 && m.stackFits && m.statusVisible;
   console.log(`[${ok?'PASS':'FAIL'}] ${mode} ${width} ${theme}: ${JSON.stringify(m)}`); if(!ok) failures.push({mode,width,theme,...m});
   if(process.env.CORAL_SCREENSHOT_DIR){fs.mkdirSync(process.env.CORAL_SCREENSHOT_DIR,{recursive:true});fs.writeFileSync(path.join(process.env.CORAL_SCREENSHOT_DIR,`branches-narrow-${mode}-${width}-${theme}.png`),Buffer.from((await Page.captureScreenshot({format:'png'})).data,'base64'));}
  }
 } finally {await client.close();}
 if(failures.length)throw Error(JSON.stringify(failures));
})().catch(e=>{console.error(e);process.exit(1);});
