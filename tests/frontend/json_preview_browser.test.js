// #27853: real artifact viewer (desktop/phone), raw clipboard, shared artifact
// MIME dispatch, workspace-file renderer, legacy/new comment anchors and contrast.
const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path');
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;
const { coralReady } = require('./helpers/wait');
const { H1, STUB } = require('./helpers/artifact_versions_stub');
const RAW = '{"name":"Coral","enabled":true,"attempts":12,"missing":null,"nested":{"value":"<script>safe</script>","large":9007199254740993}}\n';
const PRETTY = '{\n  "name": "Coral",\n  "enabled": true,\n  "attempts": 12,\n  "missing": null,\n  "nested": {\n    "value": "<script>safe</script>",\n    "large": 9007199254740993\n  }\n}';
(async () => {
 const {client,Page,Emulation,ev,waitFor,PRELOAD,install}=await connect();
 const MOD=`(window.__coralStatic || '/static/')`;
 const before=!!process.env.CORAL_JSON_BEFORE, results=[];
 const shot=async name=>{if(!process.env.CORAL_SCREENSHOT_DIR)return;fs.mkdirSync(process.env.CORAL_SCREENSHOT_DIR,{recursive:true});fs.writeFileSync(path.join(process.env.CORAL_SCREENSHOT_DIR,name+'.png'),Buffer.from((await Page.captureScreenshot({format:'png'})).data,'base64'));};
 try {
  await Page.enable();await Page.addScriptToEvaluateOnNewDocument({source:PRELOAD});
  for(const [width,height,mobile] of [[1280,800,false],[390,844,true]]) for(const theme of ['dark','light']) {
   await Emulation.setDeviceMetricsOverride({width,height,deviceScaleFactor:1,mobile});
   await Emulation.setTouchEmulationEnabled({enabled:mobile});
   await Page.navigate({url:BASE+'/'});await Page.loadEventFired();await install();await coralReady(ev);
   await ev(`(()=>{${STUB};document.documentElement.dataset.theme='${theme}';window.__jsonRaw=${JSON.stringify(RAW)};window.__jsonCopied=[];Object.defineProperty(navigator,'clipboard',{configurable:true,value:{writeText:t=>{window.__jsonCopied.push(t);return Promise.resolve();}}});const R=window.fetch;window.fetch=(u,o)=>{const p=new URL(String(u?.url||u),location.href).pathname;if(p==='/api/artifacts/${H1}')return Promise.resolve(new Response(window.__jsonRaw,{headers:{'content-type':'application/json','content-disposition':'inline; filename="settings.json"'}}));return R(u,o);};return true;})()`);
   await ev(`import(${MOD}+'artifact_viewer.js').then(v=>{v.openArtifactViewer('${H1}',{server:'local',filename:'settings.json',mediaType:'application/json'});return true;})`);
   await waitFor(`!!document.querySelector('.artifact-viewer-body pre code') && !document.querySelector('#artifact-viewer').dataset.contentPending`,'JSON viewer visible',10000);
   if(!before)await waitFor(`!!document.querySelector('.json-preview code.hljs .hljs-attr')`,'JSON highlighted',8000);
   await shot(`json-${before?'before':'after'}-${width}-${theme}`);
   results.push(await ev(`document.querySelector('.artifact-viewer-body pre code').textContent`));
   if(before)continue;
   assert.equal(results.at(-1),PRETTY,'two-space indent and original large-number lexeme');
   assert.equal(await ev(`document.querySelector('.json-preview script')!==null`),false,'JSON strings are text');
   const contrast=await ev(`(()=>{const lum=c=>{const a=c.match(/[\\d.]+/g).slice(0,3).map(Number).map(v=>{v/=255;return v<=.04045?v/12.92:((v+.055)/1.055)**2.4});return .2126*a[0]+.7152*a[1]+.0722*a[2];};const code=document.querySelector('.json-preview code'),bg=lum(getComputedStyle(code).backgroundColor);return [...code.querySelectorAll('.hljs-attr,.hljs-string,.hljs-number,.hljs-literal')].map(n=>{const fg=lum(getComputedStyle(n).color);return (Math.max(fg,bg)+.05)/(Math.min(fg,bg)+.05);});})()`);
   assert.ok(contrast.length>=5&&contrast.every(n=>n>=4.5),`${width} ${theme}: all JSON tokens have 4.5:1 contrast: ${contrast}`);
   if(mobile)await ev(`document.querySelector('.artifact-viewer-more').click();true`);
   await ev(`document.querySelector('${mobile?'.artifact-viewer-copytext-item':'.artifact-viewer-copytext'}').click();true`);
   await waitFor(`window.__jsonCopied.length>0`,'raw text copied',5000);
   assert.equal(await ev(`window.__jsonCopied.at(-1)`),RAW,'Copy text preserves original bytes');
   if(!mobile&&theme==='dark') {
    const anchored=await ev(`(async()=>{const {createHighlights}=await import(${MOD}+'artifact_comment_highlights.js');const body=document.querySelector('.artifact-viewer-body'),st={data:{},ranges:new Map(),orphan:new Set()};const comments=[{c:{id:'old',anchor:{quote:'"name":"Coral","enabled":true'}}},{c:{id:'new',anchor:{quote:'"enabled": true'}}}];createHighlights({st,dialog:document.querySelector('#artifact-viewer'),body,panel:document.createElement('div'),threads:()=>comments,groupOf:()=> 'main',render:()=>{}}).locate();return {old:st.ranges.get('old')?.toString(),fresh:st.ranges.get('new')?.toString(),orphan:[...st.orphan]};})()`);
    assert.deepEqual(anchored.orphan,[],'legacy and formatted selections both anchor');
    assert.equal(anchored.fresh,'"enabled": true');assert.ok(anchored.old.includes('\n'));
    // The real artifact-pane callback must not format before renderArtifact does.
    await ev(`import(${MOD}+'artifact_viewer.js').then(v=>{v.closeArtifactViewer();window.__m.add('json-bot','A',4,{sleeping:false});return true;})`);
    await waitFor(`(window.__qaState.liveSessions||[]).some(s=>s.name==='json-bot')`,'JSON agent ready',10000);
    await ev(`window.selectLiveSession('json-bot','claude','json-bot-id','local');true`);
    await waitFor(`document.getElementById('terminal-header-label')?.textContent==='json-bot'`,'JSON agent selected',10000);
    await ev(`(async()=>{window.__jsonDraws=0;window.__jsonObserver=new MutationObserver(records=>{for(const r of records)for(const n of r.addedNodes)if(n.nodeType===1&&n.matches('.json-preview'))window.__jsonDraws++;});window.__jsonObserver.observe(document.body,{childList:true,subtree:true});(await import(${MOD}+'preview_pane.js')).openArtifactTab('coral://artifacts/${H1}',{server:'local',filename:'settings.json',mediaType:'application/json'});return true;})()`);
    await waitFor(`!!document.querySelector('#preview-body .json-preview code.hljs')`,'artifact pane formatted and highlighted',10000);
    assert.equal(await ev(`window.__jsonDraws`),1,'artifact pane formats JSON once');
    assert.equal(await ev(`document.querySelector('#preview-body .json-preview code').textContent`),PRETTY);
    await ev(`window.__jsonObserver.disconnect();true`);

   }
  }
  assert.ok(results.every(t=>t===PRETTY),'one-line JSON should be indented (red on original renderer)');
  // Every caller of the shared renderer, including extensionless MIME +json.
  const cases=await ev(`(async()=>{const {renderArtifact}=await import(${MOD}+'artifact_preview.js');const host=document.createElement('section');document.body.append(host);const R=window.fetch;let raw='',type='application/problem+json';window.fetch=(u,o)=>String(u?.url||u).includes('/api/artifacts/${'8'.repeat(64)}')?Promise.resolve(new Response(raw,{headers:{'content-type':type}})):R(u,o);const draw=async(text,name)=>{raw=text;await renderArtifact(host,'coral://artifacts/${'8'.repeat(64)}',{server:'local',filename:name},{signal:new AbortController().signal,isStale:()=>false,renderContent:(el,text)=>{const pre=document.createElement('pre');pre.textContent=text;el.replaceChildren(pre);},setMeta:()=>{},openEntry:()=>{}});return {text:host.textContent,json:!!host.querySelector('.json-preview')};};const valid=await draw('{"value":false}','extensionless'),bad=await draw('{"value":','invalid.json'),large='{"s":"'+'x'.repeat(1024*1024)+'"}',big=await draw(large,'large.json');const { _renderContentView }=await import(${MOD}+'preview_content.js');_renderContentView(host,'{"file":null}','data.json',0,false);const file=host.textContent;_renderContentView(host,'{"broken":','data.json',0,false);const invalidFile=host.textContent;host.remove();window.fetch=R;return {valid,bad,bigRaw:big.text===large,bigJSON:big.json,file,invalidFile};})()`);
  assert.equal(cases.valid.text,'{\n  "value": false\n}');assert.ok(cases.valid.json);
  assert.deepEqual(cases.bad,{text:'{"value":',json:false});assert.ok(cases.bigRaw&&!cases.bigJSON);
  assert.equal(cases.file,'{\n  "file": null\n}');assert.equal(cases.invalidFile,'{"broken":');
  console.log('PASS JSON preview: indent, tokens, contrast, original copy, MIME, size/invalid fallbacks, files and comment anchors');
 } finally {await client.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
