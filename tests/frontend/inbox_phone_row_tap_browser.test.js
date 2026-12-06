// Task #24619 (the Operator's phone bug): on a phone a tap anywhere on a Needs you row, the right end included, opens the item for review, never the row's goal or task pill.
// (fixture copied from inbox_review_goal) #8917, then #11719: a for-review row in Needs you no longer shows its goal roll-up (the approved three-line row: no goal link, no task link, no Goal column); since #16576 (the Operator's Option B) it carries a goal pill and a task pill, only where the file has one; the Filters panel's Goal field still narrows the list and its chip says the goal. Real isolated team; only artifact storage is mocked (as inbox_artifact_review_browser).
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { connect } = require('./agent_view_harness');
const { removeBoards } = require('./helpers/board_cleanup');
const BASE = require('./test_base').BASE;
const { coralReady } = require('./helpers/wait');
(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const team = 'review-inbox-' + Date.now().toString(36), failures = [];
    const row = name => `[...document.querySelectorAll('#group-table-view .nl-row')].find(r=>r.textContent.includes(${JSON.stringify(name)}))`;
    const rows = `document.querySelectorAll('#group-table-view .nl-file')`;
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({source:PRELOAD}); await Page.addScriptToEvaluateOnNewDocument({ source: `localStorage.setItem('coral-inbox-needs-filters', JSON.stringify({ sort: 'oldest' }));` }); // the Inbox's list is read before a test can set its order: oldest first, set before the page loads (newest first is the default, #11552)
        for (const width of [390]) {
            try {
                await Emulation.setDeviceMetricsOverride({width,height:900,deviceScaleFactor:1,mobile:width===390});
                await Emulation.setTouchEmulationEnabled({enabled:width===390});
                await Page.navigate({url:BASE+'/'}); await Page.loadEventFired(); await install();
                await coralReady(ev, 'startup', 'liveList', 'liveListLoaded', 'settings');
                assert.equal(await ev(`fetch('/api/board/${team}/subscribe',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({subscriber_id:'Review Writer',job_title:'Writer'})}).then(r=>r.status)`),200);
                // Mock only artifact storage; the team exists through the real board API.
                await ev(`(() => {
                    localStorage.removeItem('coral-inbox-needs-filters');
                    const style=document.createElement('style'); style.textContent='*,*::before,*::after{transition:none!important;animation:none!important}';document.head.append(style);
                    window.__reviewWrites=[];window.__reviewFail=false;
                    window.__reviewItems=Array.from({length:13},(_,i)=>({id:(i+1).toString(16).padStart(64,'0'),name:'Review file '+String(i+1).padStart(2,'0')+'.txt',media_type:'text/plain',size:30,created_at:new Date(Date.now()-(20-i)*60000).toISOString(),task_id:i<3?11:i===3?12:i===4?13:0,task_title:i<3?'Build the installer':i===3?'Write the docs for the whole installer and the update flow, every section, with a screenshot of each step':i===4?'Loose task':'',goal_id:i<3?7:i===3?8:null,goal_title:i<3?'Ship the installer':i===3?'Docs sweep':'',source:'upload',available:true,session_id:i<11?'writer-a':'writer-b',produced_by:i<11?'Writer A':'Writer B',tags:['for review','internal'],uri:'coral://artifacts/'+(i+1).toString(16).padStart(64,'0')}));
                    const original=window.fetch, json=(body,status=200)=>Promise.resolve(new Response(JSON.stringify(body),{status,headers:{'Content-Type':'application/json'}}));
                    window.fetch=(url,opts={})=>{
                        const reviewPageURL = new URL(String(url), location.href), reviewPage = reviewPageURL.pathname === '/api/team-artifacts' ? window.__reviewFixturePage(reviewPageURL, location.href, {'${team}': window.__reviewItems}) : null; if (reviewPage) return json(reviewPage); const u=window.__reviewFixtureURL(String(url), location.origin);
                        if(u.pathname==='/api/board/${team}/artifacts'){
                            const items=window.__reviewItems.filter(a=>!u.searchParams.has('tag')||a.tags.includes(u.searchParams.get('tag'))),offset=Number(u.searchParams.get('offset')||0),limit=Number(u.searchParams.get('limit')||100);
                            return json({project:'${team}',artifacts:items.slice(offset,offset+limit),has_more:offset+limit<items.length});
                        }
                        if(u.pathname.startsWith('/api/board/${team}/artifacts/')&&u.pathname.endsWith('/tags')){
                            if(window.__reviewFail)return json({error:'Review save failed'},500);
                            const id=u.pathname.split('/').at(-2),body=JSON.parse(opts.body);window.__reviewWrites.push(body);
                            window.__reviewItems.find(a=>a.id===id).tags=body.tags;return json({tags:body.tags});
                        }
                        if(u.pathname.startsWith('/api/artifacts/')&&/^[0-9a-f]{64}$/.test(u.pathname.split('/')[3])&&(u.pathname.split('/').length===4||u.pathname.split('/')[4]==='content'))return Promise.resolve(new Response('Review preview text',{headers:{'Content-Type':'text/plain'}}));
                        return original(url,opts);
                    };return true;
                })()`);
                await ev(`localStorage.setItem('coral-inbox-needs-filters', JSON.stringify({ sort: 'oldest' }));localStorage.setItem('coral-inbox-group-mode','none'); window.switchNavTab('hub-inbox');true`); // this list is read oldest first: with newest first, a list over the page's 12 rows shows File 01 last, behind "more" (#11552)
                await ev(`import((window.__coralStatic||'/static/')+'inbox_tab.js').then(m=>m.selectInboxTab('needs')).then(()=>true)`);
                await waitFor(`!!(${row('Review file 01.txt')})`,'for-review artifact in Needs you',15000);
                                // a tap at the right end of the row's title line opens the item, not the task or the goal the pills name
                const target = await ev(`(() => { const r = ${row('Review file 01.txt')}; r.scrollIntoView({ block: 'center' }); const b = r.getBoundingClientRect(); const pills = [...r.querySelectorAll('.ir-refs .ir-numbered')].map(p => { const q = p.getBoundingClientRect(); return [Math.round(q.left), Math.round(q.right), Math.round(q.top), Math.round(q.bottom)]; }); const rights = pills.map(p => p[1]); return { x: Math.round(Math.max(...rights) + 6), y: Math.round(pills[0][2] + (pills[0][3] - pills[0][2]) / 2), pills, right: Math.round(b.right) }; })()`);
                const tap = async (x, y) => { const { Input } = client; await Input.dispatchTouchEvent({ type: 'touchStart', touchPoints: [{ x, y }] }); await Input.dispatchTouchEvent({ type: 'touchEnd', touchPoints: [] }); };
                const pill = target.pills[0], px = Math.round((pill[0] + pill[1]) / 2), py = Math.round((pill[2] + pill[3]) / 2);
                const hits = await ev(`(() => { const e = document.elementFromPoint(${px}, ${py}); return { cls: e && e.className, pill: !!(e && e.closest('.ir-numbered')), row: !!(e && e.closest('tr')) }; })()`);
                if (process.env.CORAL_SCREENSHOT_DIR) { await ev(`(() => { const d = document.createElement('div'); d.style.cssText = 'position:fixed;z-index:99999;pointer-events:none;width:26px;height:26px;border-radius:50%;border:3px solid #e11;background:rgba(238,17,17,.25);left:${px - 13}px;top:${py - 13}px'; document.body.append(d); return true; })()`); fs.mkdirSync(process.env.CORAL_SCREENSHOT_DIR, { recursive: true }); fs.writeFileSync(path.join(process.env.CORAL_SCREENSHOT_DIR, process.env.CORAL_SHOT_NAME || 'row-tap-390.png'), Buffer.from((await Page.captureScreenshot({ format: 'png' })).data, 'base64')); await ev(`(() => { document.body.lastElementChild.remove(); return true; })()`); }
                assert.ok(!hits.pill, 'on a phone a goal or task number does not take the touch (the row does): ' + JSON.stringify({ hits, target }));
                await tap(px, py);
                await waitFor(`!!document.querySelector('.artifact-viewer')`, 'a tap on the numbers at the end of the title line opens the item for review', 6000);
                assert.ok(!/\/tasks?\//.test(await ev(`location.pathname`)), 'it is not the task page');
                await ev(`document.querySelector('.artifact-viewer-close').click(); true`);
                console.log('PASS phone row tap opens the item');
            } catch(error){failures.push(width+': '+error.message);console.error(failures.at(-1));}
        }
        assert.equal(failures.length,0,failures.join('\n'));
    } finally {await removeBoards(ev,[team]).catch(()=>{});await client.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
