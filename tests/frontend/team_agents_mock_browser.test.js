// #22511: model/provider words, quiet Doing, sleeping dash, and toolbar spacing in real themes.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { connect } = require('./agent_view_harness');
const { install: installTP, seed, openTeam, goTab } = require('./helpers/team_page');
const { removeBoards } = require('./helpers/board_cleanup');
const { setTheme } = require('./helpers/contrast');
const BASE = require('./test_base').BASE;
(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const { settle, coralReady } = require('./helpers/wait').bind(ev), team = 'agents-mock-' + Date.now().toString(36);
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        for (const width of [1280, 390]) {
            await Emulation.setDeviceMetricsOverride({ width, height: width === 390 ? 844 : 800, deviceScaleFactor: 1, mobile: width === 390 });
            await Emulation.setTouchEmulationEnabled({ enabled: width === 390 });
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(); await installTP(ev); await seed(ev, team);
            await ev(`(() => { for (const s of window.__LIVE) s.model = 'claude-opus-4-1-20250805'; const real = window.fetch; window.fetch = (u,o) => {
                if (new URL(String(u),location.href).pathname === '/api/board/${team}/status') return Promise.resolve(new Response(JSON.stringify({agents: [
                    {name:'Orchestrator',subscriber_id:'Orchestrator',session_id:'sid-1',agent_type:'claude',availability:'busy',open_tasks:2,task_since:new Date(Date.now()-600000).toISOString(),tasks:[{id:412,title:'Promo code validation',status:'in_progress'}]},
                    {name:'Backend Dev',subscriber_id:'Backend Dev',session_id:'sid-2',agent_type:'claude',availability:'sleeping',reason:'Sleeping',open_tasks:0,tasks:[]},
                    ...['UI Designer','Docs Writer','QA Engineer','Release Engineer'].map((name,i)=>({name,subscriber_id:name,session_id:'sid-extra-'+i,agent_type:'claude',availability:'available',open_tasks:0,tasks:[]}))
                ]}), {status:200,headers:{'content-type':'application/json'}})); return real(u,o); }; return true; })()`);
            await openTeam(ev, waitFor, team); await goTab(ev, settle, 'Agents');
            await waitFor(`document.querySelectorAll('.agents-row').length === 6`, 'six mock agents');
            for (const theme of ['dark', 'light']) {
                await setTheme(ev, theme);
                const m = await ev(`(() => { const rows=[...document.querySelectorAll('.agents-row')], working=rows.find(r=>r.querySelector('.ir-name').textContent==='Orchestrator'), sleeping=rows.find(r=>r.querySelector('.ir-name').textContent==='Backend Dev'), more=document.querySelector('.team-agents-body .team-tb-filter > .filter-menu-btn'); return {
                    modelGeometry: (()=>{const b=working.querySelector('.agent-model'),c=getComputedStyle(b);return {badge:b.clientWidth,scroll:b.scrollWidth,cell:b.parentElement.clientWidth,font:c.font,cols:getComputedStyle(working).gridTemplateColumns};})(), model:working.querySelector('.agent-model').textContent, modelFits:working.querySelector('.agent-model').scrollWidth <= working.querySelector('.agent-model').clientWidth + 1, dash:sleeping.querySelector('.ir-time').textContent,
                    doing:working.querySelector('[data-col=doing]')?.textContent || working.querySelector('.ir-context').textContent,
                    quiet:!!working.querySelector('[data-col=doing] .ir-link'), count:!!document.querySelector('p.team-agents-count'),
                    moreHeight:Math.round(more.getBoundingClientRect().height), moreKeys:[...document.querySelectorAll('.team-agents-body .team-tb-filter [role=menuitemcheckbox]')].map(i=>i.dataset.filter),
                    idleContext:sleeping.querySelector('.ir-context')?.textContent, listGap:document.querySelector('.agents-rows').getBoundingClientRect().top-document.querySelector('.team-agents-body .list-bar-search-row').getBoundingClientRect().bottom, moreLabel:more.getAttribute('aria-label'), duration:working.querySelector('.ir-time').textContent, sortColor:innerWidth>=768 ? getComputedStyle(document.querySelector('.ir-hcell:has(.ir-sort[aria-label$=\", ascending\"]) .ir-sort')).color : null, arrowColor:innerWidth>=768 ? getComputedStyle(document.querySelector('.ir-hcell:has(.ir-sort[aria-label$=\", ascending\"]) .ir-sort-arrow')).color : null, activeSort:document.querySelector('.ir-hcell:has(.ir-sort[aria-label$=\", ascending\"])')?.textContent, primaryChat:!!document.querySelector('.btn-primary[aria-label^="Open chat"]'),
                    workersClear:document.querySelector('.team-workers').getBoundingClientRect().top >= Math.max(...rows.map(r=>r.getBoundingClientRect().bottom))-1,
                    searchShown:!!document.querySelector('.team-agents-body .list-bar-search-wrap').getClientRects().length, searchIcon:getComputedStyle(document.querySelector('.team-agents-body .list-bar-search-wrap'),'::before').content, workingBorder:getComputedStyle(more).borderRightWidth, workingShown:!!more.getClientRects().length && !!document.querySelector('.team-agents-body .team-tb-filter [data-filter=working]'),
                    overflow:document.documentElement.scrollWidth>innerWidth+1
                }; })()`);
                assert.equal(m.searchShown,width===1280); assert.equal(m.workingShown,true); if(width===390) assert.equal(m.workingBorder,'1px'); if(width===1280) assert.equal(m.searchIcon,'""');
                assert.ok(m.workersClear, 'Workers stays below all six agent rows');
                assert.equal(m.model, width === 1280 ? 'Claude · Opus 4.1' : 'Opus 4.1');
                assert.ok(m.modelFits, 'provider and model fit their badge: '+JSON.stringify(m.modelGeometry)); assert.equal(m.dash, '—'); assert.equal(m.doing.trim(), '#412 Promo code validation');
                assert.ok(m.listGap >= 12); assert.equal(m.moreLabel, 'Show agents that are: All'); assert.ok(m.moreKeys.includes('working') && m.moreKeys.length >= 4, 'the State menu lists Working and the states the More states select had (task #24554): '+JSON.stringify(m.moreKeys)); assert.equal(m.duration, '10m'); if(width===1280) assert.match(m.activeSort || '', /On task/); if(width===390) assert.equal(m.idleContext, 'Idle · ready to wake'); assert.equal(m.count, false); assert.equal(m.primaryChat, false); assert.equal(m.overflow, false);
                if (width === 1280) { assert.equal(m.sortColor,m.arrowColor,'active sort label and arrow use the same accent'); assert.ok(m.quiet); assert.equal(m.moreHeight,32); }
                if (process.env.CORAL_SCREENSHOT_DIR) { fs.mkdirSync(process.env.CORAL_SCREENSHOT_DIR,{recursive:true}); fs.writeFileSync(`${process.env.CORAL_SCREENSHOT_DIR}/agents-${width}-${theme}.png`,Buffer.from((await Page.captureScreenshot({format:'png'})).data,'base64')); }
            }
            if(width===390) { await ev(`document.querySelector('.team-agents-body .team-tb-filter [data-filter=working]').click(); true`); await waitFor(`document.querySelectorAll('.agents-row').length===1`,'Working filters the six agents'); await ev(`document.querySelector('.team-agents-body .team-tb-filter [data-filter=working]').click(); true`); await waitFor(`document.querySelectorAll('.agents-row').length===6`,'Working picked again on a phone goes back to All (the State menu, task #24554)'); }
            if(width===1280) { const colors=await ev(`(()=>{const r=[...document.querySelectorAll('.agents-row')].find(r=>r.querySelector('.ir-name').textContent==='Backend Dev'),b=r.querySelector('.ir-actions [aria-label^=Wake]'),reference=document.createElement('button'); reference.className='btn btn-primary';document.body.append(reference);const c={primary:b.classList.contains('btn-primary'),wake:getComputedStyle(b).backgroundColor,expected:getComputedStyle(reference).backgroundColor};reference.remove();return c;})()`); assert.ok(colors.primary); assert.equal(colors.wake,colors.expected,'Wake uses primary fill'); const box=await ev(`(()=>{const r=[...document.querySelectorAll('.agents-row')].find(r=>r.querySelector('.ir-name').textContent==='Backend Dev').getBoundingClientRect();return {x:r.right-70,y:r.top+r.height/2};})()`); await client.Input.dispatchMouseEvent({type:'mouseMoved',...box}); if(process.env.CORAL_SCREENSHOT_DIR) fs.writeFileSync(`${process.env.CORAL_SCREENSHOT_DIR}/agents-hover-1280.png`,Buffer.from((await Page.captureScreenshot({format:'png'})).data,'base64')); } await ev(`[...document.querySelectorAll('.agents-row')].find(r=>r.querySelector('.ir-name').textContent==='Backend Dev').querySelector('.ir-more').click(); true`);
            await waitFor(`!![...document.querySelectorAll('[role=menuitem],.ir-actions button')].find(b=>/^Wake/.test(b.textContent))`, 'sleeping agent offers Wake');
            console.log('PASS Agents mock content and geometry at '+width);
        }
    } finally { await removeBoards(ev,[team]).catch(()=>{}); await client.close(); }
})().catch(e=>{console.error(e);process.exit(1);});
