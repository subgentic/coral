// #23437: review counts and complete filenames share one bounded line, adapting to real width.
const fs=require('node:fs');
const assert=require('node:assert/strict');
const {connect}=require('./agent_view_harness');
const {coralReady}=require('./helpers/wait');
const BASE=require('./test_base').BASE;
(async()=>{
 const {client,Page,Emulation,ev,waitFor,PRELOAD,install}=await connect();const sheets=[];await client.Network.enable();client.Network.requestWillBeSent(p=>{if(p.request.url.includes('/css/review_file_summary.css'))sheets.push(p.request.url)});const team='filename-fit',theme='light';
 try{
 await Page.enable();await Page.addScriptToEvaluateOnNewDocument({source:PRELOAD});
 await Page.addScriptToEvaluateOnNewDocument({source:"localStorage.setItem('coral-inbox-group-mode','goal');"});
 for(const width of [1280,390]){
 await Emulation.setDeviceMetricsOverride({width,height:900,deviceScaleFactor:1,mobile:width===390});
 await Page.navigate({url:BASE+'/'});await Page.loadEventFired();await install();await coralReady(ev,'startup','settings');
   await ev(`(()=>{document.documentElement.dataset.theme=${JSON.stringify(theme)};const original=window.fetch.bind(window),json=b=>Promise.resolve(Response.json(b));const rows=Array.from({length:12},(_,i)=>i+1).map(n=>({id:n.toString(16).repeat(64),uri:'coral://artifacts/'+n.toString(16).repeat(64),name:'review-document-'+n+'.md',produced_by:'Developer',session_id:'producer-'+n,available:true,tags:n===1?['for review']:['for review','read'],created_at:new Date().toISOString(),goal_id:1,goal_title:'Build the app',series_id:'review-'+n,version:1}));window.__discoveryRows=rows;window.fetch=(url,o)=>{const u=new URL(String(url),location.href);if(u.pathname==='/api/team-artifacts')return json(window.__reviewFixturePage(u,location.href,{'${team}':rows}));return original(url,o);};return true})()`);
   await ev(`window.switchNavTab('hub-inbox');import((window.__coralStatic||'/static/')+'inbox_tab.js').then(m=>m.selectInboxTab('needs')).then(()=>true)`);

 await waitFor(`!!document.querySelector('.needs-ledger .nl-goal')`,'review goal');
 await ev(`document.querySelector('.needs-ledger .nl-goal .nl-group-toggle').click();true`);
 await waitFor(`document.querySelector('.needs-ledger .nl-goal .nl-group-toggle').getAttribute('aria-expanded')==='false'`,'collapsed review goal');
 await waitFor(`!!document.querySelector('.review-file-summary')?.textContent.includes('+')`,'bounded names and more count');
 const result=await ev(`(()=>{const n=document.querySelector('.review-file-summary'),r=n.getBoundingClientRect(),prefix=n.querySelector('.review-file-count'),names=[...n.querySelectorAll('.review-file-name:not([hidden])')],more=n.querySelector('.review-file-more');return {text:n.textContent,width:r.width,height:r.height,line:parseFloat(getComputedStyle(n).lineHeight),overflow:n.scrollWidth>n.clientWidth+1,count:prefix.textContent,shown:names.length,more:more.textContent,full:n.title,maximal:(()=>{const next=n.querySelector('.review-file-name[hidden]');if(!next)return true;next.hidden=false;const overflow=n.scrollWidth>n.clientWidth+1;next.hidden=true;return overflow;})(),pageOverflow:document.documentElement.scrollWidth>innerWidth};})()`);
 assert.equal(result.count,'12 to review:');assert.ok(result.shown<12);assert.equal(result.more,'+'+(12-result.shown)+' more');assert.equal(result.overflow,false);assert.equal(result.pageOverflow,false);assert.ok(result.height<=result.line+2);assert.ok(result.full.includes('review-document-12.md'));assert.equal(result.maximal,true,'the next complete filename would overflow');
 if(process.env.CORAL_SCREENSHOT_DIR){fs.mkdirSync(process.env.CORAL_SCREENSHOT_DIR,{recursive:true});fs.writeFileSync(process.env.CORAL_SCREENSHOT_DIR+'/filename-fit-'+width+'.png',Buffer.from((await Page.captureScreenshot({format:'png'})).data,'base64'));}
 await ev(`import((window.__coralStatic||'/static/')+'inbox_sidebar.js').then(m=>m.openInboxGroup('artifacts')).then(()=>true)`);
 await waitFor(`!!document.querySelector('.artifact-table-controls button')`,'Inbox artifacts');
 await ev(`(()=>{const b=[...document.querySelectorAll('.artifact-table-controls button')].find(b=>/^Group/.test(b.textContent));if(!b.textContent.includes('Goal'))b.click();return true})()`);
 await waitFor(`[...document.querySelectorAll('.artifact-goal-head .review-file-summary')].some(n=>n.clientWidth>0&&n.querySelector('.review-file-more').textContent.includes('+'))`,'same bounded helper in grouped Artifacts').catch(async e=>{console.log(await ev(`JSON.stringify([...document.querySelectorAll('.artifact-goal-head .review-file-summary')].map(n=>({width:n.clientWidth,scroll:n.scrollWidth,more:n.querySelector('.review-file-more')?.textContent,head:n.closest('.artifact-goal-head').clientWidth,style:getComputedStyle(n).cssText})))`));throw e;});
 assert.equal(await ev(`[...document.querySelectorAll('.artifact-goal-head .review-file-summary')].filter(n=>n.clientWidth>0).every(n=>n.scrollWidth<=n.clientWidth+1&&n.querySelector('.review-file-count').textContent==='12 to review:')`),true,'Artifacts preserves count and fits complete names too');
 }
 await ev(`(async()=>{const {reviewFileSummary}=await import((window.__coralStatic||'/static/')+'review_file_summary.js');const host=document.createElement('div');host.id='summary-resize-proof';host.style.width='200px';host.append(reviewFileSummary(['first-review.md','second-review.md']));document.body.append(host)})()`);
 await waitFor(`document.querySelector('#summary-resize-proof .review-file-more')?.hidden===false`,'narrow summary has a remaining count');
 await ev(`document.getElementById('summary-resize-proof').style.width='1000px';true`);
 await waitFor(`document.querySelector('#summary-resize-proof .review-file-more')?.hidden===true`,'wide summary restores both filenames');
 assert.equal(await ev(`document.querySelector('#summary-resize-proof .review-file-summary').textContent`),'2 to review: first-review.md, second-review.md','hidden More leaves no stale count or trailing space after resize');
 assert.equal(sheets.length,0,'filename fitting adds no serial stylesheet request before the list can paint');
 await ev(`document.getElementById('summary-resize-proof').remove();true`);
 }finally{await client.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
