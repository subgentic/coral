const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;
const { TOUCH_AREA } = require('./helpers/touch_area');
const STUB = `(() => {
    const real = window.fetch; const json = (o, status) => Promise.resolve(new Response(JSON.stringify(o), { status: status || 200, headers: { 'Content-Type': 'application/json' } }));
        window.__jobs = [{ id: 1, name: 'nightly-build-job', description: '', timezone: 'UTC', agent_type: 'claude', repo_path: '/work/p', base_branch: 'main', prompt: 'Do it.', enabled: 1, max_duration_s: 3600, cleanup_worktree: 0, flags: '', consecutive_failures: 0, cron_expr: '0 2 * * *', next_fire_at: new Date(Date.now() + 36e5).toISOString() }];
    window.__runs = [];
    window.fetch = (u, o) => {
        const url = String(u), method = (o && o.method) || 'GET';
        if (url.endsWith('/api/skills') || url.includes('/api/skills?')) return json({skills:[{id:'1'.repeat(32),name:'release-notes',description:'Write the release notes.',version:1,status:'approved',publisher_kind:'operator',created_at:'2026-11-02T09:00:00Z',decided_at:'2026-11-02T09:00:00Z'}]});
        if (url.includes('/api/system/auth-status')) return json({strict_local_auth:true,password_set:true,authenticated:true});
        if (method === 'GET' && /\\/api\\/scheduled\\/runs\\/recent/.test(url)) return json({ runs: window.__runs });
        if (method === 'GET' && /\\/api\\/workflows\\/runs\\/recent/.test(url)) return json({ runs: [] });
        if (method === 'GET' && /\\/api\\/scheduled\\/jobs$/.test(url)) return json({ jobs: window.__jobs });
        if (/\\/api\\/scheduled\\/jobs\\/(\\d+)\\/runs/.test(url)) return json({ runs: [], total: 0 });
        if (method === 'GET' && /\\/api\\/workflows$/.test(url)) return json({ workflows: [] });
        return real(u, o);
    };
    return true; })()`;

(async () => {
 const {Page,Emulation,ev,waitFor,PRELOAD,install}=await connect();
 const shot=async name=>{if(!process.env.CORAL_SCREENSHOT_DIR)return; const fs=require('node:fs');fs.mkdirSync(process.env.CORAL_SCREENSHOT_DIR,{recursive:true});fs.writeFileSync(`${process.env.CORAL_SCREENSHOT_DIR}/${name}.png`,Buffer.from((await Page.captureScreenshot({format:'png'})).data,'base64'));};
 try {
 await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({source:PRELOAD});
 await Page.addScriptToEvaluateOnNewDocument({source:STUB});
 for (const width of [390,360,640,1280]) {
  for (const tab of ['automations','skills']) {
   await Emulation.setDeviceMetricsOverride({width,height:width===360?780:844,deviceScaleFactor:1,mobile:false});
   await Page.navigate({url:BASE+(tab==='skills'?'/skills':'/automations/jobs')}); await Page.loadEventFired(); await install();
   const host=tab==='skills'?'#skills-view':'#group-table-view';
   await waitFor(`!!document.querySelector('${host} .dt-row')`, tab+' row',15000);
   await require('./helpers/theme').swapTheme(ev,'dark');
   await ev(`document.documentElement.style.fontSize='16px'`);
   if(width<640) {
    await waitFor(`document.querySelector('#top-phone-bar .phone-library-primary') && getComputedStyle(document.querySelector('${host} .page-header-actions')).display === 'none' && getComputedStyle(document.querySelector('${host} .dt-sortbar')).display === 'none'`, 'compact library controls',5000);
    const layout=await ev(`(()=>{const b=document.querySelector('#top-phone-bar'),r=document.querySelector('${host} .dt-row');return {header:b.getBoundingClientRect().height,row:r.getBoundingClientRect().top,find:!!b.querySelector('.phone-bar-find'),primary:!!b.querySelector('.phone-library-primary'),overflow:document.documentElement.scrollWidth>innerWidth};})()`);
    assert.ok(layout.find,tab+' search is a top-bar icon'); assert.ok(layout.primary,tab+' primary lives in the top bar');
    assert.equal(layout.header,48,'one top bar row: '+JSON.stringify(layout));
    assert.ok(layout.row<=188,'first row starts within 188 px: '+JSON.stringify(layout)); assert.equal(layout.overflow,false);
    assert.equal(await ev(`document.querySelector('.phone-library-controls').getBoundingClientRect().height`),42,'mock filter row is 42 px');
    const touches=await ev(`[...document.querySelectorAll('.phone-library-controls > span > button')].map(e=>(${TOUCH_AREA})(e))`);
    assert.equal(touches.length,2);
    assert.equal(await ev(`document.querySelector('#top-phone-bar .phone-library-primary').getBoundingClientRect().height`),30,'compact primary matches the mock');
    assert.ok(await ev(`(()=>{const t=(${TOUCH_AREA})(document.querySelector('#top-phone-bar .phone-library-primary'));return t.w>=44&&t.h>=44;})()`),'compact primary retains its 44 px touch area'); assert.ok(touches.every(t=>t.after&&t.w>=44&&t.h>=44),'compact chips retain 44 px touch areas: '+JSON.stringify(touches));
    assert.ok(await ev(`[...document.querySelectorAll('.phone-library-controls > span > button')].every(e=>{const a=(${TOUCH_AREA})(e),mx=(a.l+a.r)/2,my=(a.t+a.b)/2;return [[a.l+1,my],[a.r-1,my],[mx,a.t+1],[mx,a.b-1]].every(([x,y])=>document.elementFromPoint(x,y)?.closest('button')===e);})`),'chip touch areas receive taps at every edge');
    if(tab==='skills') {
     const inset=await ev(`(()=>{const h=document.querySelector('#skills-view'),r=h.querySelector('.dt-row'),time=r.querySelector('.dt-mail-time, .ir-native-time time, .dt-time, time');const a=r.getBoundingClientRect(),t=time?.getBoundingClientRect();return {left:parseFloat(getComputedStyle(h).paddingLeft),right:parseFloat(getComputedStyle(h).paddingRight),rowLeft:a.left,rowRight:a.right,timeLeft:t?.left,timeRight:t?.right};})()`);
     assert.equal(inset.left,16,'Skills keeps its list side padding'); assert.equal(inset.right,16,'Skills keeps its right list padding');
     assert.ok(inset.rowLeft>=16 && inset.rowRight<=width-16,'Skills row stays inside its padded list: '+JSON.stringify(inset));
     assert.ok(inset.timeLeft>=16 && inset.timeRight<=width-16,'the full Skills date fits: '+JSON.stringify(inset));
    }
    await shot(`phone-library-${tab}-${width}`);
    await ev(`document.querySelector('#top-phone-bar .phone-bar-find').click()`);
    await waitFor(`document.activeElement.matches('.phone-bar-search')`,'search focuses');
    await ev(`(()=>{const q=document.activeElement;q.value='no-match-library';q.dispatchEvent(new Event('input',{bubbles:true}));q.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}));})()`);
    await waitFor(`document.querySelectorAll('${host} .dt-row').length===0`,'search actually filters the list');
    assert.equal(await ev(`document.querySelector('#top-phone-bar').hasAttribute('data-search-open')`),false,'Escape closes search');
    await ev(`(()=>{const q=document.querySelector('#top-phone-bar .phone-bar-search');q.value='';q.dispatchEvent(new Event('input',{bubbles:true}));})()`);
    await waitFor(`!!document.querySelector('${host} .dt-row')`,'cleared search restores row');
    await ev(`document.getElementById('phone-library-more').click()`);
    await waitFor(`!document.getElementById('phone-library-more-menu').hidden`,'More opens');
    const labels=await ev(`document.getElementById('phone-library-more-menu').textContent`);
    assert.match(labels,tab==='automations'?/Docs: Scheduled jobs/:/Skills/);
    if(tab==='skills') {
     await ev(`[...document.querySelectorAll('#phone-library-more-menu button')].find(b=>/About Skills/.test(b.textContent)).click()`);
     await waitFor(`!!document.querySelector('.ainfo-modal')`,'About Skills opens from More');
     assert.match(await ev(`document.querySelector('.ainfo-body').textContent`),/reusable instructions/);
     const aboutFocus = await ev(`(() => {const m=document.querySelector('.ainfo-modal'),b=m._focusOpener;return {opener:b?.id, label:b?.getAttribute('aria-label'), connected:b?.isConnected, active:document.activeElement?.outerHTML?.slice(0,200)};})()`);
     await ev(`document.querySelector('.ainfo-x').click()`);
     await waitFor(`document.activeElement?.id==='phone-library-more'`,'About returns focus to More').catch(async e=>{throw new Error(e.message+' '+JSON.stringify({width,tab,before:aboutFocus,after:await ev(`({active:document.activeElement?.outerHTML?.slice(0,200),more:document.getElementById('phone-library-more')?.outerHTML?.slice(0,200),cls:document.body.className,modals:[...document.querySelectorAll('.modal')].filter(m=>m.getClientRects().length).map(m=>m.className)})`)}));});
    } else await ev(`document.getElementById('phone-library-more').dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}))`);
    await waitFor(`!!document.getElementById('phone-library-filter')`,'filter after redraw');
    await ev(`document.getElementById('phone-library-filter').click()`);
    await waitFor(`!document.getElementById('phone-library-filter-menu').hidden`,'filter opens');
    assert.ok(await ev(`document.querySelectorAll('#phone-library-filter-menu [role=menuitemcheckbox]').length>1`),'all state choices remain');
    const choice=tab==='skills'?'approved':'active';
    await ev(`[...document.querySelectorAll('#phone-library-filter-menu button')].find(b=>b.dataset.filter==='${choice}').click()`);
    await waitFor(`document.querySelector('.phone-library-filter')?.dataset.value==='${choice}'`,'filter choice is reflected');
    await waitFor(`document.activeElement?.id==='phone-library-filter'`,'filter focus survives redraw');
    await waitFor(`!!document.getElementById('phone-library-sort')`, 'sort chip after redraw');
    await ev(`document.getElementById('phone-library-sort').click()`);
    await waitFor(`!document.getElementById('phone-library-sort-menu').hidden`,'Sort opens');
    await ev(`document.querySelector('#phone-library-sort-menu button:last-child').click()`);
    await waitFor(`document.getElementById('phone-library-sort').textContent.includes('↓')`,'reverse order reflected');
    await ev(`document.getElementById('phone-library-filter').click()`);
    await waitFor(`!document.getElementById('phone-library-filter-menu').hidden`,'filter reopens');
    const allKey=tab==='skills'?'':'all';
    await ev(`[...document.querySelectorAll('#phone-library-filter-menu button')].find(b=>b.dataset.filter===${JSON.stringify(allKey)}).click()`);
    await waitFor(`document.querySelector('.phone-library-filter')?.dataset.value===${JSON.stringify(allKey)}`,'All restores the full list');
   } else {
    await waitFor(`!document.body.classList.contains('phone-library-active')`,'desktop restored');
    assert.ok(await ev(`document.querySelector('${host} .page-header-actions').getClientRects().length>0`),'desktop action group remains');
   }
  }
 }
 await Emulation.setTouchEmulationEnabled({enabled:true});
 await Emulation.setDeviceMetricsOverride({width:800,height:480,deviceScaleFactor:1,mobile:true});
 for(const tab of ['automations','skills']) {
  await Page.navigate({url:BASE+(tab==='skills'?'/skills':'/automations/jobs')}); await Page.loadEventFired(); await install();
  await waitFor(`!!document.querySelector('${tab==='skills'?'#skills-view':'#group-table-view'} .dt-row')`,'landscape list');
  assert.equal(await ev(`document.body.classList.contains('phone-library-active')`),false,'800 px landscape retains its existing header');
  assert.equal(await ev(`!!document.querySelector('#top-phone-bar .phone-bar-find')`),false,'800 px retains the existing search row');
 }
 console.log('PASS compact phone library headers, search, More, sort and desktop restoration');
 } finally {await Page.close?.();}
})().catch(e=>{console.error(e);process.exit(1)});
