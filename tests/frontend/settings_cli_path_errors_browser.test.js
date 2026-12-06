// #24694: provider path examples, rejection words, editable failed values and pasted quotes.
// Platform and PUT answers are fixtures; no host CLI path or saved setting is changed.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { connect } = require('./agent_view_harness');
const { coralReady } = require('./helpers/wait');
const BASE = require('./test_base').BASE;
(async () => {
 const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
 const problems=[]; const check=(ok,msg)=>{if(!ok)problems.push(msg);};
 try {
  await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({source:PRELOAD});
  await Emulation.setDeviceMetricsOverride({width:1280,height:900,deviceScaleFactor:1,mobile:false});
  for (const platform of ['Win32','MacIntel']) {
   await Page.navigate({url:BASE+'/'}); await Page.loadEventFired(); await install(); await coralReady(ev);
   await ev(`(()=>{Object.defineProperty(navigator,'platform',{value:${JSON.stringify(platform)},configurable:true});Object.defineProperty(navigator,'userAgentData',{value:undefined,configurable:true});const real=window.fetch;window.__pathCalls=[];window.__pathError='';window.fetch=(u,o)=>{const p=new URL(String(u),location.href).pathname;if(p==='/api/settings'&&o?.method==='PUT'){window.__pathCalls.push(JSON.parse(o.body));return Promise.resolve(new Response(JSON.stringify(window.__pathError?{error:window.__pathError}:{ok:true}),{status:window.__pathError?400:200,headers:{'Content-Type':'application/json'}}));}if(p==='/api/system/cli-check')return Promise.resolve(new Response(JSON.stringify({found:true,status:'available'}),{headers:{'Content-Type':'application/json'}}));return real(u,o);};return true;})()`);
   await ev(`window.showSettingsModal('providers');true`);
   await waitFor(`!!document.getElementById('settings-cli-path-claude')?.dataset.filled`,'path fields filled',10000);
   const examples=await ev(`Array.from(document.querySelectorAll('input[id^="settings-cli-path-"]'),e=>({id:e.id,placeholder:e.placeholder}))`);
   check(examples.some(e=>e.id==='settings-cli-path-opencode'),`${platform} OpenCode path field included`);
   for(const e of examples) check(e.placeholder.includes('Full path, e.g. ')&&!e.placeholder.includes('undefined'),`${platform} ${e.id} valid example: ${e.placeholder}`);
   for (const type of ['claude','codex']) {
    const id='settings-cli-path-'+type, name=type==='claude'?'Claude Code':'Codex';
    const expected=platform==='Win32'?(type==='claude'?'C:\\Users\\you\\.local\\bin\\claude.exe':'C:\\Users\\you\\AppData\\Roaming\\npm\\codex.cmd'):`/usr/local/bin/${type}`;
    const placeholder=await ev(`document.getElementById(${JSON.stringify(id)}).placeholder`);
    check(placeholder.includes(expected),`${platform} ${type} example: ${placeholder}`);
    await ev(`document.getElementById('settings-provider-advanced-${type}').open=true;true`);
    for (const [suffix,words] of [['no file at X',`This file doesn't exist. Enter the full path to ${name}.`],['X is not executable',`This file can't be run. Enter the full path to ${name}.`],['X goes through a folder Windows will not open (an untrusted mount point), and Coral could not follow it to the program (access denied)','X goes through a folder Windows will not open (an untrusted mount point), and Coral could not follow it to the program (access denied)'],['A future helpful validation reason','A future helpful validation reason']]) {
     const attempted=platform==='Win32'?`C:\\Manual Tools\\missing-${type}.exe`:`/missing tools/${type}`;
     const count=await ev(`window.__pathCalls.length`);
     const edit=attempted+String(count);
     await ev(`(()=>{window.__pathError=${JSON.stringify(`cli_path_${type}: ${suffix}`)};const e=document.getElementById(${JSON.stringify(id)});e.focus();e.value=${JSON.stringify(edit)};e.dispatchEvent(new Event('input',{bubbles:true}));e.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true}));return true;})()`);
     await waitFor(`window.__pathCalls.length>${count}&&!document.getElementById(${JSON.stringify(id)}).disabled`,'path rejected',5000);
     const result=await ev(`(()=>{const e=document.getElementById(${JSON.stringify(id)});e.scrollIntoView({block:'center'});return {value:e.value,text:e.closest('.sv-row').querySelector('.settings-save-status').textContent};})()`);
     check(result.value===edit,`${platform} ${type} rejected value kept: ${result.value}`);
     check(result.text.includes(words)&&!result.text.includes('cli_path_'),`${platform} ${type} rejection: ${result.text}`);
     if(platform==='Win32'&&type==='claude'&&suffix.includes('untrusted mount')&&process.env.CORAL_SCREENSHOT_DIR){fs.mkdirSync(process.env.CORAL_SCREENSHOT_DIR,{recursive:true});fs.writeFileSync(process.env.CORAL_SCREENSHOT_DIR+'/settings-cli-path-windows.png',Buffer.from((await Page.captureScreenshot({format:'png'})).data,'base64'));}
    }
    const count=await ev('window.__pathCalls.length');
    const path=platform==='Win32'?`C:\\Manual Tools\\${type}.exe`:`/manual tools/${type}`;
    await ev(`(()=>{window.__pathError='';const e=document.getElementById(${JSON.stringify(id)});e.focus();e.value=${JSON.stringify('"'+path+'"')};e.dispatchEvent(new Event('input',{bubbles:true}));e.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true}));return true;})()`);
    await waitFor(`window.__pathCalls.length>${count}&&!document.getElementById(${JSON.stringify(id)}).disabled`,'quoted path response',5000);
    check(await ev(`window.__pathCalls.at(-1)[${JSON.stringify('cli_path_'+type)}]===${JSON.stringify(path)}`),`${platform} ${type} paired quotes stripped, spaces kept`);
   }
  }
 } finally {await client.close();}
 assert.deepEqual(problems,[]);console.log('PASS CLI path platform examples, clear errors, editable rejected value and pasted quotes');
})().catch(e=>{console.error(e);process.exit(1);});
