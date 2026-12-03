// #24016: opening recorder/regression, built on inbox_review_read and artifact_comment_send fixtures.
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const {connect}=require('./agent_view_harness'),{coralReady}=require('./helpers/wait');
const {removeBoards}=require('./helpers/board_cleanup');
const fixture=require('./helpers/review_open_fixture'),rf=require('./helpers/review_fixture');
const BASE=require('./test_base').BASE;
const widths=(process.env.REVIEW_OPEN_WIDTHS||'1280,390').split(',').map(Number);
const kinds=(process.env.REVIEW_OPEN_KINDS||'markdown,html,image,versions,comments').split(',');
const imageBytes=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAeAAAAEECAIAAAB/Y3BWAAAGVUlEQVR4nO3Uya0kVRRF0TAnXMAKJtiAA0VT9H2ncAM/8OF7wYQJDjBAQgiyfkb+ysxz4uaSlgFX5z3t5en3PwAotMQvAOAkgQYoJdAApQQaoJRAA5QSaIBSAg1QSqABSgk0QCmBBigl0AClBBqglEADlBJogFICDVBKoAFKCTRAKYEGKCXQAKUEGqCUQAOUEmiAUgINUEqgAUoJNEApgQYoJdAApQQaoJRAA5QSaIBSAg1QSqABSgk0QCmBBigl0AClBBqglEADlBJogFICDVzTn7+9v0f8zkMQaOAKdnZZqS8i0MBbeXGaZfosgQZe6CpplulnCDTwElevs0b/n0ADF7tRnTX6PwQauMxN66zR/ybQwAXuUGeN/odAA3vdrc4a/TeBBna5c501+kmggT0iddZogQbOE+gIgQbOCNb5wRst0MAZAp0i0MBz4nV+5EYLNPCceJoFGuC0eJoFGuCEeJcfvNECDbxRPMoCnT8C6BSPskDnjwA6xaMs0PkjgE7xKAt0/gigUzzKAp0/AugUj7JA548AOsWjLND5I4BO8SgLdP4IoFM8ygKdPwLoFI+yQOePADrFoyzQ+SOATvEoC3T+CKBWvMsPW+cngQaeF0+zQAOcFk+zQAO8kTqnCDRwhkCnCDRwnjpHCDRwnkBHCDSwizrfn0ADe6nznQk0cAF1vieBBi6jzncj0MDF1Pk+BBp4CXW+A4EGXkidb02ggbcizbcj0MAVSPMtCDRwTbp8RQINUEqgAUoJNEApgQYoJdAApQQaoJRAA5QSaIBSAg1QSqABSgk0QCmBBigl0AClBBqglEADlBJogFICDVBKoAFKCTRAKYEGKCXQAKUEGqCUQAOUEmiAUgINUEqgAUoJNEApgQYoJdAApQQaoJRAA5QSaIBSAg1QSqABSgk0QCmBBigl0AClBBqglEADlBJogFICDVBKoAFKCTRAKYEGKCXQAKUEGqCUQAOUEmiAUgINUEqgAUoJNEApgQYoJdAApQQaoJRAA5QSaIBSAg1QSqABSgk0QKllfbUBUEigAUoJNEApgQYoJdAApZb1gw2AQgINUEqgAUoJNEApgQYotawfbgAUEmiAUgINUEqgAUoJNECpZf1oA6CQQAOUEmiAUgINUEqgAUot68cbAIUEGqCUQAOUEmiAUgINUGpZX28Rv75+D+B5qUCVEGigVzyRAg1wWjyRAg1wWjyRAg1wWjyR6UB/skXEHx7olwpUCYEGesUTKdAAp8UTKdAAp8UTKdAAp8UTmQ70p1tE/OGBfqlAlRBooFc8kQINcFo8kQL9tl69+85Z8X92N9awxqQ14okU6Ef8drdjDWtMWiOeyHSgP9siHvzb3Y41rDFpjVSgSgj0NNawxqQ14okU6Ef8drdjDWtMWiOeyAcN9BXt+XbxI61hjThrHI5AT2MNa1hjjGX9fDu6Xd8ufaQ1rBFnjcMR6GmsYQ1rjCHQ01jDGtYYQ6CnsYY1rDGGQE9jDWtYY4xl/WI7ul3fLn2kNawRZ43DEehprGENa4wh0NNYwxrWGEOgp7GGNawxhkBPYw1rWGOMZf1yO7pd3y59pDWsEWeNwxHoaaxhDWuMIdDTWMMa1hhDoKexhjWsMYZAT2MNa1hjjGX9aju6Xd8ufaQ1rBFnjcMR6GmsYQ1rjCHQ01jDGtYYQ6CnsYY1rDGGQE9jDWtYY4xl/Xo7ul3fLn2kNawRZ43DEehprGENa4wh0NNYwxrWGEOgp7GGNawxhkBPYw1rWGOMZf1mO7pd3y59pDWsEWeNwxHoaaxhDWuMIdDTWMMa1hhDoKexhjWsMYZAT2MNa1hjjGX9dju6Xd8ufaQ1rBFnjcMR6GmsYQ1rjCHQ01jDGtYYQ6CnsYY1rDGGQE9jDWtYY4xl/W47ul3fLn2kNawRZ43DEehprGENa4wh0NNYwxrWGEOgp7GGNawxhkBPYw1rWGOMZf1+O7pd3y59pDWsEWeNwxHoaaxhDWuMIdDTWMMa1hhDoKexhjWsMYZAT2MNa1hjjGX9YQOgkEADlBJogFICDVBKoAFKLeuPGwCFBBqglEADlBJogFICDVBqWX/aACgk0AClBBqglEADlBJogFLL+vMGQCGBBigl0AClBBqglEADlFrWXzYACgk0QCmBBigl0AClBBqg1F81eqRWTDpSwAAAAABJRU5ErkJggg==','base64');
(async()=>{
 const h=await connect(),{client,Page,Emulation,ev,waitFor,PRELOAD,install}=h;
 require('./helpers/paused').safePaused(client,async e=>{await client.Fetch.fulfillRequest({requestId:e.requestId,responseCode:200,responseHeaders:[{name:'Content-Type',value:'image/png'}],body:imageBytes.toString('base64')});});
 const team='review-open-'+Date.now().toString(36),phase=process.env.CAPTURE_PHASE||'after',out=process.env.CORAL_SCREENSHOT_DIR,results=out&&fs.existsSync(path.join(out,'results.json'))?JSON.parse(fs.readFileSync(path.join(out,'results.json'),'utf8')):[];
 const helperSource=`(()=>{const reviewFixtureDigest=${rf.reviewFixtureDigest};window.__reviewFixtureURL=${rf.reviewFixtureURL};window.__reviewFixturePage=${rf.reviewFixturePage};})()`;
 let browser=null;
 async function run({engine,width,kind,evaluate,navigate,wait,click,screenshot,screencast,networkTrace=[]}){
  await navigate();await coralReady(evaluate,'startup','liveList','liveListLoaded','settings');
  assert.equal(await evaluate(`fetch('/api/board/${team}/subscribe',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({subscriber_id:'Review Writer',job_title:'Writer'})}).then(r=>r.status)`),200);
  const name=await evaluate(`(${fixture.installReviewOpenFixture})(${JSON.stringify({team,kind,slowContent:!!process.env.REVIEW_OPEN_SLOW_PREFS})})`);
  if(process.env.REVIEW_OPEN_SLOW_PREFS)await evaluate(`localStorage.setItem('coral-artifact-comments:text/markdown','open');true`);
  await evaluate(`window.switchNavTab('hub-inbox');true`);await evaluate(`import((window.__coralStatic||'/static/')+'inbox_tab.js').then(m=>m.selectInboxTab('needs')).then(()=>true)`);
  await wait(`!![...document.querySelectorAll('.nl-file')].find(r=>r.getClientRects().length&&r.textContent.includes(${JSON.stringify(name)}))`,'review row');
  await evaluate(`(${fixture.recordReviewOpening})()`);
  const prefix=`${engine}-${width}-${kind}`,framesDir=out&&path.join(out,prefix);if(framesDir)fs.mkdirSync(framesDir,{recursive:true});
  const stop=screencast?await screencast(framesDir):null;
  const film=engine==='webkit'&&framesDir?(async()=>{for(let n=0;n<10;n++)await screenshot(path.join(framesDir,`frame-${String(n).padStart(3,'0')}.png`));})():null;
  await click(name);if(film)await film;
  await wait('window.__capture.frames.at(-1)?.at>=1450','record completed');
  if(out)fs.writeFileSync(path.join(framesDir,'diagnostic.json'),JSON.stringify({networkTrace,page:await evaluate(`({capture:window.__capture,images:[...document.images].map(i=>({src:i.src,complete:i.complete,width:i.naturalWidth})),text:document.querySelector('#artifact-viewer')?.textContent?.slice(0,1000),resources:performance.getEntriesByType('resource').map(r=>r.name)})`)},null,2));
  if(kind==='versions')assert.ok(await evaluate(`document.querySelectorAll('.vc-version option').length>=2`),'two actual version choices');
  if(kind==='image')assert.ok(await evaluate(`!!document.querySelector('.image-panes img')?.naturalWidth`),'image decoded');if(stop)await stop();
  const capture=await evaluate('window.__capture'),painted=capture.frames.filter(f=>f.visible&&f.prepared);
  if(out)fs.writeFileSync(path.join(framesDir,'trace-failed.json'),JSON.stringify(capture,null,2));
  if(process.env.REVIEW_OPEN_SLOW_PREFS)assert.ok(await evaluate(`document.querySelector('.ac-toggle').getAttribute('aria-expanded')==='true'`),'comments preference survives comments arriving before content');
  assert.ok(painted.length,`${prefix}: document paints`);
  if(!process.env.CAPTURE_ONLY){if(kind==='html')assert.ok(painted[0].htmlReady,`${prefix}: HTML loaded before first document paint`);assert.equal(new Set(painted.map(f=>f.toolbar)).size,1,`${prefix}: toolbar final on first paint ${JSON.stringify([...new Set(painted.map(f=>f.toolbar))])}`);assert.ok(new Set(painted.map(f=>JSON.stringify(f.rect))).size<=2,`${prefix}: at most one layout shift`);assert.equal(new Set(painted.map(f=>JSON.stringify(f.toolbarRects))).size,1,`${prefix}: toolbar controls do not move`);assert.ok(new Set(painted.map(f=>f.contentNode)).size<=2,`${prefix}: at most one content swap`);assert.ok(!capture.frames.some(f=>f.rowsReplaced),`${prefix}: background rows intact`);}
  const requests=await evaluate(`performance.getEntriesByType('resource').filter(r=>r.startTime>=window.__capture.start).map(r=>({url:r.name,start:r.startTime-window.__capture.start,duration:r.duration}))`);
  const fixtureRequests=await evaluate('window.__reviewOpenRequests.filter(r=>r.start>=window.__capture.start).map(r=>({...r,start:r.start-window.__capture.start}))');
  const result={engine,width,kind,...capture,requests,fixtureRequests};const prior=results.findIndex(r=>r.engine===engine&&r.width===width&&r.kind===kind);if(prior>=0)results.splice(prior,1);results.push(result);if(out)fs.writeFileSync(path.join(out,'results.json'),JSON.stringify(results,null,2));if(out){fs.writeFileSync(path.join(framesDir,'trace.json'),JSON.stringify(result,null,2));await screenshot(path.join(framesDir,'settled.png'));}
  await evaluate(`document.querySelector('.artifact-viewer-close').click();true`);
  console.log('PASS',prefix,'first paint',painted[0].at,'ms');
 }
 try{
  await Page.enable();await Page.addScriptToEvaluateOnNewDocument({source:PRELOAD});
  if(process.env.CAPTURE_PHASE==='export-preload'&&out)fs.writeFileSync(path.join(out,'preload.js'),PRELOAD);
  if(process.env.REVIEW_OPEN_ENGINE!=='webkit')for(const width of widths)for(const kind of kinds){
   await client.Fetch.disable();
   if(kind==='image'){await client.Fetch.enable({patterns:[{urlPattern:'*/api/artifacts/'+ '1'.padStart(64,'0')+'*',resourceType:'Image'}]});}
   await Emulation.setDeviceMetricsOverride({width,height:800,deviceScaleFactor:1,mobile:width===390});await Emulation.setTouchEmulationEnabled({enabled:width===390});
   await run({engine:'chromium',width,kind,evaluate:ev,wait:waitFor,navigate:async()=>{await Page.navigate({url:BASE+'/'});await Page.loadEventFired();await install();},click:async name=>{const point=await ev(`(()=>{const r=[...document.querySelectorAll('.nl-file')].find(r=>r.textContent.includes(${JSON.stringify(name)}));const b=r.querySelector('.nl-file-open').getBoundingClientRect();return{x:b.x+b.width/2,y:b.y+b.height/2}})()`);await client.Input.dispatchMouseEvent({type:'mousePressed',button:'left',clickCount:1,...point});await client.Input.dispatchMouseEvent({type:'mouseReleased',button:'left',clickCount:1,...point});},screenshot:async file=>fs.writeFileSync(file,Buffer.from((await Page.captureScreenshot({format:'png'})).data,'base64')),screencast:async dir=>{let n=0;const handler=async e=>{if(dir)fs.writeFileSync(path.join(dir,`frame-${String(n++).padStart(3,'0')}.jpg`),Buffer.from(e.data,'base64'));await Page.screencastFrameAck({sessionId:e.sessionId});};client.on('Page.screencastFrame',handler);await Page.startScreencast({format:'jpeg',quality:70,maxWidth:800,everyNthFrame:1});return async()=>{await Page.stopScreencast();client.removeListener('Page.screencastFrame',handler);};}});
  }
  // Opt-in author evidence only; the ordinary gate remains the one Chrome suite.
  if(process.env.REVIEW_OPEN_WEBKIT){
   const pw=require(process.env.REVIEW_OPEN_WEBKIT);browser=await pw.webkit.launch();const cookies=(await client.Network.getAllCookies()).cookies.map(({name,value,domain,path,expires,httpOnly,secure,sameSite})=>({name,value,domain,path,expires,httpOnly,secure,sameSite:sameSite||'Lax'}));
   const webkitKinds=(process.env.REVIEW_OPEN_WEBKIT_KINDS||kinds.join(',')).split(',');
   for(const width of widths)for(const kind of webkitKinds){
    const ctx=await browser.newContext({viewport:{width,height:800},serviceWorkers:'block',...(out?{recordVideo:{dir:path.join(out,`webkit-${width}-${kind}`),size:{width:Math.min(width,800),height:Math.round(800*Math.min(width,800)/width)}}}:{}),hasTouch:width===390,isMobile:width===390,timezoneId:'UTC'});await ctx.addCookies(cookies);const p=await ctx.newPage(),networkTrace=[];p.on('request',r=>networkTrace.push({url:r.url(),type:r.resourceType()}));p.on('requestfailed',r=>networkTrace.push({failed:r.url(),reason:r.failure()}));if(kind==='image')await ctx.route('**/*',route=>{const request=route.request();networkTrace.push({routed:request.url(),type:request.resourceType()});if(new URL(request.url()).pathname==='/api/artifacts/'+'1'.padStart(64,'0')){networkTrace.push({fulfilled:request.url()});return route.fulfill({status:200,contentType:'image/png',body:imageBytes});}return route.continue();});await p.addInitScript({content:helperSource+`;${PRELOAD}`});
    const evaluate=expression=>p.evaluate(expression),wait=(expression,what)=>require('./helpers/wait').bind(evaluate).waitFor(expression,what,15000);
    await run({engine:'webkit',width,kind,evaluate,wait,networkTrace,navigate:()=>p.goto(BASE),click:name=>p.locator('.nl-file').filter({hasText:name}).first().locator('.nl-file-open').click(),screenshot:file=>p.screenshot({path:file})});await ctx.close();if(out)await p.video().saveAs(path.join(out,`webkit-${width}-${kind}`,'opening.webm'));
   }
  }
  if(out)fs.writeFileSync(path.join(out,'results.json'),JSON.stringify(results,null,2));
 }finally{await browser?.close();await removeBoards(ev,[team]);await client.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
