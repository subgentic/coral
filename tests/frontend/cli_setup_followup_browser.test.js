// #24754: missing-provider setup, visible path rejections and install alternatives.
const assert=require('node:assert/strict'),fs=require('node:fs');
const {connect}=require('./agent_view_harness');
const {coralReady}=require('./helpers/wait');
const BASE=require('./test_base').BASE;
(async()=>{
 const {client,Page,Emulation,ev,waitFor,PRELOAD,install}=await connect(),problems=[];
 const check=(ok,msg)=>{if(!ok)problems.push(msg);};
 try{
  await Page.enable();await Page.addScriptToEvaluateOnNewDocument({source:PRELOAD});
  for(const width of [1280,390]){
   await Emulation.setDeviceMetricsOverride({width,height:900,deviceScaleFactor:1,mobile:width===390});
   await Page.navigate({url:BASE+'/'});await Page.loadEventFired();await install();await coralReady(ev);
   await ev(`(()=>{const real=fetch;window.__bad='';window.fetch=(u,o={})=>{const url=new URL(String(u),location.href);if(url.pathname==='/api/system/cli-check'){const t=url.searchParams.get('type'),win=t==='claude'&&window.__winClaude;return Promise.resolve(new Response(JSON.stringify({found:false,status:'missing',install_command:win?'irm https://claude.ai/install.ps1 | iex':'npm install -g fixture-cli',...(win?{install_note:'Run this in PowerShell. Or, with Node.js 22 or later: npm install -g @anthropic-ai/claude-code'}:{}),install_url:'https://example.com/install/'+t}),{headers:{'Content-Type':'application/json'}}));}if(url.pathname==='/api/settings'&&o.method==='PUT')return Promise.resolve(new Response(JSON.stringify({error:window.__bad}),{status:400,headers:{'Content-Type':'application/json'}}));return real(u,o);};return true;})()`);
   await ev(`window.showSettingsModal('providers');true`);
   await waitFor(`!!document.getElementById('settings-cli-path-claude')?.dataset.filled`,'CLI path filled',8000);
   await waitFor(`!!document.querySelector('#settings-provider-claude .prov-card-setup button')`,'Claude setup probe settled',8000);
   check(await ev(`document.querySelector('#settings-provider-claude').closest('.prov-card').textContent.includes('Not installed')`),`${width}: Claude missing status`);
   await ev(`document.querySelector('#settings-provider-claude').closest('.prov-card').querySelector('.prov-card-setup button')?.click();document.getElementById('settings-provider-advanced-claude').open=true;document.getElementById('settings-cli-path-claude').focus();true`);
   await waitFor(`document.activeElement?.id==='settings-cli-path-claude'`,'setup opens path',5000);
   for(const [i,reason] of ['no file at /missing/claude','/missing/claude is not executable','/missing/claude is not a file'].entries()){
    await ev(`(()=>{window.__bad=${JSON.stringify('cli_path_claude: '+reason)};const e=document.getElementById('settings-cli-path-claude');e.value='/missing/claude-${i}';e.dispatchEvent(new Event('input',{bubbles:true}));const pane=e.closest('.settings-pane');if(pane)pane.scrollTop=0;e.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true}));return true;})()`);
    await waitFor(`!document.getElementById('settings-cli-path-claude').disabled&&document.getElementById('settings-cli-path-claude').closest('.sv-row').textContent.includes('Not saved.')`,'path rejection',5000);
    const r=await ev(`(()=>{const e=document.getElementById('settings-cli-path-claude'),s=e.closest('.sv-row').querySelector('.settings-save-status'),r=s.getBoundingClientRect(),m=document.querySelector('#settings-modal .modal-content')||document.getElementById('settings-modal'),b=m.getBoundingClientRect();return {value:e.value,text:s.textContent,visible:r.top>=b.top&&r.bottom<=Math.min(b.bottom,innerHeight),overflow:document.documentElement.scrollWidth>innerWidth+1};})()`);
    if(i===0) check(r.text.includes('No file at /missing/claude. Check the path, or install Claude Code.'),`${width}: requested missing-path copy ${r.text}`);
    if(process.env.CORAL_SCREENSHOT_DIR){fs.mkdirSync(process.env.CORAL_SCREENSHOT_DIR,{recursive:true});fs.writeFileSync(`${process.env.CORAL_SCREENSHOT_DIR}/path-${width}-${i}.png`,Buffer.from((await Page.captureScreenshot({format:'png'})).data,'base64'));}
    check(r.value===`/missing/claude-${i}`&&!r.text.includes('cli_path_')&&r.visible&&!r.overflow,`${width} rejection ${i}: ${JSON.stringify(r)}`);
   }
   if(process.env.CORAL_SCREENSHOT_DIR){fs.mkdirSync(process.env.CORAL_SCREENSHOT_DIR,{recursive:true});fs.writeFileSync(`${process.env.CORAL_SCREENSHOT_DIR}/path-${width}.png`,Buffer.from((await Page.captureScreenshot({format:'png'})).data,'base64'));}
   await ev(`document.querySelector('#settings-modal [data-on-click="hide-settings-modal"]')?.click();document.getElementById('settings-modal').style.display='none';true`);
   await ev(`window.__winClaude=true;true`); // a Windows server's Claude: the native installer, with its note (task #25804)
   await ev(`(async()=>{const m=await import((window.__coralStatic||'/static/')+'first_team.js');const p=m.firstTeamParts();const box=document.createElement('section');box.id='fixture-first-team';box.append(p.body,p.actions);document.body.append(box);return true;})()`);
   // One provider at a time, Claude Code first, each with its one command (task #28972, the connect screen the Operator approved in task #28966: it replaced the list of every provider with its install page link).
   await waitFor(`!!document.querySelector('#fixture-first-team .first-team-steps .first-team-command code')`,'missing provider install steps',8000);
   const shown=()=>ev(`(()=>{const box=document.getElementById('fixture-first-team');return{picked:box.querySelector('.first-team-pick [aria-checked=true]')?.textContent,picks:Array.from(box.querySelectorAll('.first-team-pick [role=radio]'),b=>b.textContent),commands:Array.from(box.querySelectorAll('.first-team-command code'),c=>c.textContent),text:box.querySelector('.first-team-steps').textContent};})()`);
   if(process.env.CORAL_SCREENSHOT_DIR){await ev(`document.getElementById('fixture-first-team').scrollIntoView({block:'start'});true`);fs.writeFileSync(`${process.env.CORAL_SCREENSHOT_DIR}/install-${width}.png`,Buffer.from((await Page.captureScreenshot({format:'png'})).data,'base64'));}
   const claude=await shown();
   check(claude.picked==='Claude Code'&&claude.picks.length===2&&claude.commands.length===1,`${width}: one provider at a time, Claude Code first ${JSON.stringify(claude)}`);
   check(claude.commands[0]==='irm https://claude.ai/install.ps1 | iex'&&claude.text.includes('Run this in PowerShell. Or, with Node.js 22 or later: npm install -g @anthropic-ai/claude-code')&&!claude.text.includes('npm needs Node.js'),`${width}: Windows Claude: the native installer and its note ${JSON.stringify(claude)}`);
   await ev(`document.querySelectorAll('#fixture-first-team .first-team-pick [role=radio]')[1].click();true`);
   await waitFor(`document.querySelector('#fixture-first-team .first-team-pick [aria-checked=true]')?.textContent==='Codex'`,'Codex picked',8000);
   const codex=await shown();
   check(codex.commands.length===1&&codex.commands[0]==='npm install -g fixture-cli'&&codex.text.includes('npm needs Node.js installed.'),`${width}: Codex: npm, with its Node line ${JSON.stringify(codex)}`);
   await ev(`window.__winClaude=false;document.getElementById('fixture-first-team')?.remove();true`);
  }
  await ev(`(async()=>{const {detect}=await import((window.__coralStatic||'/static/')+'provider_detect.js');const real=fetch;window.__early=null;window.__settled=false;window.fetch=(u,o)=>{const p=new URL(String(u),location.href);if(p.pathname!=='/api/system/cli-check')return real(u,o);const t=p.searchParams.get('type'),answer=d=>new Response(JSON.stringify(d),{headers:{'Content-Type':'application/json'}});if(t==='claude')return new Promise(r=>window.__releaseSlow=()=>r(answer({found:false})));return Promise.resolve(answer({found:true,signed_in:true,path:'/fixture/codex'}));};window.__detection=detect(false,['claude','codex'],'',d=>window.__early=d).then(d=>{window.__settled=true;return d;});return true;})()`);
  await waitFor(`window.__early?.type==='codex'`,'Codex appears before slow Claude',5000);
  check(await ev(`!window.__settled`),'Codex ready before slow probe settles');
  await ev(`window.__releaseSlow();true`);await waitFor(`window.__settled`,'probe cleanup',5000);
 }finally{await client.close();}
 assert.deepEqual(problems,[]);console.log('PASS CLI setup follow-up');
})().catch(e=>{console.error(e);process.exit(1);});
