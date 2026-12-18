// #26416: real isolated mock permission; default focus and every phone option.
'use strict';
if(process.platform==='win32'){console.log('SKIPPED: ready mock wrapper requires POSIX');process.exit(0);} // as inbox_real_prompt and info_real_agent (task #27603)
const assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const CDP=require('./helpers/cdp');const {BASE}=require('./test_base');const {readyMock}=require('./helpers/ready_mock_agent');
(async()=>{
 const client=await CDP({port:Number(process.env.CDP_PORT||9222)});const {Page,Runtime,Emulation}=client;
 const ev=async expression=>{const r=await Runtime.evaluate({expression,awaitPromise:true,returnByValue:true});if(r.exceptionDetails)throw Error(JSON.stringify(r.exceptionDetails));return r.result.value};
 const {waitFor,coralReady}=require('./helpers/wait').bind(ev);
 const api=(method,p,body)=>ev(`fetch(${JSON.stringify(p)},{method:${JSON.stringify(method)},headers:{'Content-Type':'application/json'},body:${body===undefined?'undefined':JSON.stringify(JSON.stringify(body))}}).then(async r=>({status:r.status,data:await r.json()}))`);
 let mock;const spec=path.join(os.tmpdir(),'permission-phone-'+process.pid+'.json');
 const labels=['Yes','Yes, and always allow access to /tmp from this project','Yes, and enable auto mode','No'];
 try{
 await Page.enable();await Runtime.enable();await Page.navigate({url:BASE});await Page.loadEventFired();await coralReady();
 fs.writeFileSync(spec,JSON.stringify({permission:{kind:'permission',context:['touch /tmp/mock-test'],options:labels.map(label=>({label}))}}));
 mock=await readyMock(api,{MOCK_AGENT_DIALOGS:spec});const a=await mock.launch('Phone permission mock');const sid=JSON.stringify(a.session_id),live=`(window._coralGetLiveSessions()||[]).find(s=>s.session_id===${sid})`,route='/api/sessions/live/'+encodeURIComponent(a.session_name);
 await waitFor(`!!(${live})&&!(${live}).starting`,'mock ready',{timeout:40000});
 for(const width of [1280,390]){
 await Emulation.setDeviceMetricsOverride({width,height:844,deviceScaleFactor:1,mobile:width===390});
 await ev(`window.switchNavTab('agents');Promise.resolve(window.selectLiveSession(${JSON.stringify(a.session_name)},'claude',${sid},'local')).then(()=>window.showChatView()).then(()=>{document.activeElement?.blur();return true})`);
 const sent=await api('POST',route+'/send',{command:'MOCK_DIALOG permission',session_id:a.session_id,agent_type:'claude'});assert.ok([200,202].includes(sent.status));
 await waitFor(`document.querySelectorAll('#live-history-messages .cni-answer').length===4`,'four permission choices',{timeout:15000});
 await ev(`document.activeElement?.blur();import((window.__coralStatic||'/static/')+'needs_input_focus.js').then(m=>m.takeKeyboard(document.querySelector('#live-history-messages .chat-needs-input')))`);
 assert.equal(await ev('document.activeElement.dataset.n'),'1',width+': Yes is focused');
 for(let n=1;n<=4;n++){
 const geometry=await ev(`(()=>{const b=document.querySelector('#live-history-messages .cni-answer[data-n="${n}"]');b.scrollIntoView({block:'center'});const r=b.getBoundingClientRect();return {text:b.textContent,w:r.width,h:r.height,display:getComputedStyle(b).display,left:r.left,right:r.right}})()`);
 assert.ok(geometry.w>0&&geometry.h>=(width===390?40:1)&&geometry.left>=0&&geometry.right<=width+1,width+': option '+n+' reachable '+JSON.stringify(geometry));
 }
 await ev(`document.querySelector('#live-history-messages .cni-answer[data-n="2"]').click();true`);
 await waitFor(`fetch(${JSON.stringify(route+'/capture?agent_type=claude&session_id='+a.session_id)}).then(r=>r.json()).then(d=>String(d.capture||'').includes('DIALOG permission ANSWERED option 2'))`,'standing choice reaches mock as option 2',{timeout:10000});
 await waitFor(`!(${live})?.waiting_for_input`,'hook answer clears waiting',{timeout:10000});
 console.log(width+': all options reachable, focus Yes, mock answered option 2');
 }
 // Row rendering uses the server's explicit approval classification; labels alone fail closed.
 const rowCheck=await ev(`(async()=>{
 const {answerCell}=await import((window.__coralStatic||'/static/')+'inbox_answer.js');
 const real=fetch;window.__rowFixture={unnumbered:true,target:'touch /tmp/test',options:[{n:1,label:'Yes, run command',kind:'allow_once'},{n:2,label:'Yes, always allow',kind:'allow_always'},{n:4,label:'No, cancel',kind:'reject'}]};
 window.fetch=(u,o)=>String(u).includes('/row-fixture/')?Promise.resolve(new Response(JSON.stringify({prompt_options:window.__rowFixture}),{status:200,headers:{'Content-Type':'application/json'}})):real(u,o);
 window.__rowHost=document.createElement('div');document.body.append(window.__rowHost);
 window.__rowHost.append(answerCell({name:'row-fixture',session_id:'row-fixture-id',agent_type:'agy',server:'local',waiting_for_input:true,waiting_kind:'permission',waiting_since:'2026-12-14T00:00:00Z'},{dismiss:false}));
 return true;
 })()`);assert.equal(rowCheck,true);
 await waitFor(`window.__rowHost.querySelectorAll('.inbox-answer').length===2`,'recognized agy row has one-time Yes and No',{timeout:10000});
 assert.deepEqual(await ev(`[...window.__rowHost.querySelectorAll('.inbox-answer')].map(b=>b.textContent)`),['Yes, run command','No, cancel']);
 await ev(`window.__rowHost.remove();true`);
 }finally{if(mock)await mock.stop();fs.rmSync(spec,{force:true});await client.close()}
})().catch(e=>{console.error(e);process.exit(1)});
