// #23437: review counts and complete filenames share one bounded line, adapting to real width.
const assert=require('node:assert/strict');
const {connect}=require('./agent_view_harness');
const {coralReady}=require('./helpers/wait');
const BASE=require('./test_base').BASE;
(async()=>{
 const {client,Page,Emulation,ev,waitFor,PRELOAD,install}=await connect();const team='filename-fit',theme='light';
 try{
 await Page.enable();await Page.addScriptToEvaluateOnNewDocument({source:PRELOAD});
 await Page.addScriptToEvaluateOnNewDocument({source:"localStorage.setItem('coral-inbox-group-mode','goal');"});
 for(const width of [1280,390]){
 await Emulation.setDeviceMetricsOverride({width,height:900,deviceScaleFactor:1,mobile:width===390});
 await Page.navigate({url:BASE+'/'});await Page.loadEventFired();await install();await coralReady(ev,'startup','settings');
   await ev(`(()=>{document.documentElement.dataset.theme=${JSON.stringify(theme)};const original=window.fetch.bind(window),json=b=>Promise.resolve(Response.json(b));const rows=Array.from({length:12},(_,i)=>i+1).map(n=>({id:n.toString(16).repeat(64),uri:'coral://artifacts/'+n.toString(16).repeat(64),name:'review-document-'+n+'.md',produced_by:'Developer',session_id:'producer-'+n,available:true,tags:n===1?['for review']:['for review','read'],created_at:new Date().toISOString(),goal_id:1,goal_title:'Build the app',series_id:'review-'+n,version:1}));window.__discoveryRows=rows;window.fetch=(url,o)=>{const u=new URL(String(url),location.href);if(u.pathname==='/api/team-artifacts')return json(window.__reviewFixturePage(u,location.href,{'${team}':rows}));return original(url,o);};return true})()`);
   await ev(`window.switchNavTab('hub-inbox');import((window.__coralStatic||'/static/')+'inbox_tab.js').then(m=>m.selectInboxTab('needs')).then(()=>true)`);

 await waitFor(`!!document.querySelector('.needs-ledger .nl-goal')`,'review goal');
 await waitFor(`!!document.querySelector('.review-file-summary')?.textContent.includes('+')`,'bounded names and more count');
 const result=await ev(`(()=>{const n=document.querySelector('.review-file-summary'),r=n.getBoundingClientRect(),prefix=n.querySelector('.review-file-count'),names=[...n.querySelectorAll('.review-file-name:not([hidden])')],more=n.querySelector('.review-file-more');return {text:n.textContent,width:r.width,height:r.height,line:parseFloat(getComputedStyle(n).lineHeight),overflow:n.scrollWidth>n.clientWidth+1,count:prefix.textContent,shown:names.length,more:more.textContent,full:n.title,pageOverflow:document.documentElement.scrollWidth>innerWidth};})()`);
 assert.equal(result.count,'12 to review:');assert.ok(result.shown<12);assert.equal(result.more,'+'+(12-result.shown)+' more');assert.equal(result.overflow,false);assert.equal(result.pageOverflow,false);assert.ok(result.height<=result.line+2);assert.ok(result.full.includes('review-document-12.md'));
 }
 }finally{await client.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
