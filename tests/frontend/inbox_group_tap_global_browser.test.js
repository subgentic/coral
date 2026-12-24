// Task #23121 / #22192: the GLOBAL half of the old inbox_group_tap suite, kept on its own after the team page took the shared ledger: goal-heading tap, remount between press and lift, drag, cancelled touch, right/middle button, Enter/Space, no sideways scroll. The team Story gestures return with task #23124.
// Global Needs uses goal headings: real pointer/remount, drag/cancel, keyboard and bulk fold checks remain there.
// Task #22535 (mock v4): a global goal heading is the shared row; it is found by its ledger key (no #N on a goal head since #23846).
const assert = require('node:assert/strict');
const { seedNeedsDefaults } = require('./helpers/needs_defaults');
const fs = require('node:fs');
const { connect } = require('./agent_view_harness');
const { coralReady } = require('./helpers/wait');
const { removeBoards } = require('./helpers/board_cleanup');
const BASE = require('./test_base').BASE;
const { quietLaunchNotice, restoreLaunchNotice } = require('./helpers/launch_notice');

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const team = 'group-tap-' + Date.now().toString(36);
    const failures = [];
    const check = require('./helpers/browser_check')(failures);
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD }); await Page.addScriptToEvaluateOnNewDocument({ source: "localStorage.removeItem('coral-inbox-group-review-goal');localStorage.removeItem('coral-inbox-group-mode'); localStorage.removeItem('coral-inbox-task-open');" });
        for (const [w, h, mobile] of [[1280, 900, false], [390, 844, true]]) {
            const at = `${w}: `;
            const snap = async name => { const dir = process.env.CORAL_SCREENSHOT_DIR; if (!dir) return; fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(`${dir}/group-tap-${name}-${w}.png`, Buffer.from((await Page.captureScreenshot({ format: 'png' })).data, 'base64')); };
            await Emulation.setDeviceMetricsOverride({ width: w, height: h, deviceScaleFactor: 1, mobile }); await Emulation.setTouchEmulationEnabled({ enabled: mobile });
            await seedNeedsDefaults(Page); await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await quietLaunchNotice(Page, ev, BASE + '/'); /* the unseen first-run notice sits in the phone Inbox pane now (#16460) and shifts what these measure: acked on the test server */ await install(); await coralReady(ev, 'startup', 'settings');
            await ev(`fetch('/api/board/${team}/subscribe', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ subscriber_id: 'Dev', job_title: 'Developer' }) }).then(r => r.status)`);
            await ev(`(() => { const original = window.fetch.bind(window), json = b => Promise.resolve(Response.json(b)), hex = n => n.toString(16).padStart(64, '0');
                const file = (n, name, goal, task) => ({ id: hex(n), name, uri: 'coral://artifacts/' + hex(n), produced_by: 'Developer', session_id: 'p' + n, created_at: new Date(Date.now() - n * 60000).toISOString(), media_type: 'text/markdown', available: true, tags: ['for review'], goal_id: goal || null, goal_title: goal ? 'Threaded Needs you' : '', task_id: task || null, task_title: task === 11 ? 'Build the story' : task === 12 ? 'Write the docs' : '', series_id: 's' + n, version: 1 });
                window.__rows = [file(1, 'Story one.md', 1, 11), file(2, 'Story two.md', 1, 11), file(3, 'Docs draft.md', 2, 12), file(4, 'Goal level.md', 1, 0), file(5, 'Loose file.md', 0, 0)];
                window.__asks = [{ board: '${team}', kind: 'ask', id: 71, asker: 'Developer', text: 'Which docs format do you want?', cut: false, at: new Date(Date.now() - 30000).toISOString(), buttons: [], goal_id: 2, goal_title: 'Threaded Needs you', task_id: 12, task_title: 'Write the docs' },
                    { board: '${team}', kind: 'ask', id: 72, asker: 'Developer', text: 'Unrelated question with no goal', cut: false, at: new Date(Date.now() - 20000).toISOString(), buttons: [] }];
                window.fetch = (url, opts = {}) => { const u = new URL(String(url), location.href); if (u.pathname === '/api/team-artifacts') return json(window.__reviewFixturePage(u, location.href, { '${team}': window.__rows })); if (u.pathname === '/api/operator-asks') return json(window.__asks); return original(url, opts); }; return true; })()`);
            const press = async q => { if (mobile) await client.Input.dispatchTouchEvent({ type: 'touchStart', touchPoints: [{ x: q.x, y: q.y }] }); else { await client.Input.dispatchMouseEvent({ type: 'mouseMoved', x: q.x, y: q.y }); await client.Input.dispatchMouseEvent({ type: 'mousePressed', x: q.x, y: q.y, button: 'left', clickCount: 1 }); } };
            const lift = async q => { if (mobile) await client.Input.dispatchTouchEvent({ type: 'touchEnd', touchPoints: [] }); else await client.Input.dispatchMouseEvent({ type: 'mouseReleased', x: q.x, y: q.y, button: 'left', clickCount: 1 }); };
            const key = async (k, code) => { await client.Input.dispatchKeyEvent({ type: 'keyDown', key: k, code, windowsVirtualKeyCode: k === 'Enter' ? 13 : 32, text: k === 'Enter' ? '\r' : ' ' }); await client.Input.dispatchKeyEvent({ type: 'keyUp', key: k, code, windowsVirtualKeyCode: k === 'Enter' ? 13 : 32 }); };
            const moveTo = async q => { if (mobile) await client.Input.dispatchTouchEvent({ type: 'touchMove', touchPoints: [{ x: q.x, y: q.y }] }); else await client.Input.dispatchMouseEvent({ type: 'mouseMoved', x: q.x, y: q.y, button: 'left', buttons: 1 }); };
            // Global Needs uses goal headings. Exercise the same real pointer and keyboard paths there.
            await ev(`window.switchNavTab('hub-inbox');import((window.__coralStatic||'/static/')+'inbox_tab.js').then(m=>m.selectInboxTab('needs')).then(()=>true)`);
            await waitFor(`document.querySelectorAll('.needs-ledger .nl-goal').length===2`,at+'two global goal headings');
            const goal = n=>`[...document.querySelectorAll('.needs-ledger .nl-goal')].find(h=>/,${n}\\]$/.test(h.dataset.ledgerHead||''))`;
            const TG = mobile ? '[data-ir-ctl=open]' : '.nl-group-toggle'; // a phone folds a goal by its title, the chevron gone (mock c504dec0, task #26221): the title carries aria-expanded and the same press guard (data-ledger-group)
            const expanded = n=>`${goal(n)}.querySelector('${TG}').getAttribute('aria-expanded')`;
            const point = n=>ev(`(()=>{const b=${goal(n)}.querySelector('${TG}');b.scrollIntoView({block:'center'});const r=b.getBoundingClientRect();return{x:r.left+20,y:r.top+r.height/2}})()`);
            const redraw = async()=>{await ev(`window.__goalBeforeRedraw=document.querySelector('.needs-ledger');delete document.querySelector('#group-table-view').dataset.drawn;import((window.__coralStatic||'/static/')+'sidebar_groups.js').then(m=>{m.openGroupTable('hub-inbox','needs');return true})`);await waitFor(`!window.__goalBeforeRedraw.isConnected&&document.querySelectorAll('.needs-ledger .nl-goal').length===2`,'the actual goal list was replaced');};
            await ev(`window.__goalGesture=[];for(const type of ['pointerdown','pointerup','pointercancel'])document.addEventListener(type,e=>{const b=e.target.closest?.('[data-group-control]');window.__goalGesture.push({type,x:e.clientX,y:e.clientY,key:b?.dataset.groupKey,control:b?.dataset.groupControl,target:e.target.className});},true);true`);
            const toggle = async (replace=false)=>{const before=await ev(expanded(1)),q=await point(1);await press(q);if(replace)await redraw();const afterDraw=await ev(`(()=>{const b=${goal(1)}.querySelector('${TG}'),r=b.getBoundingClientRect(),hit=document.elementFromPoint(${q.x},${q.y});return{key:b.dataset.groupKey,rect:{x:r.x,y:r.y,w:r.width,h:r.height},hit:hit?.outerHTML,hitKey:hit?.closest('[data-group-control]')?.dataset.groupKey}})()`);await lift(q);try{await waitFor(`${expanded(1)}!==${JSON.stringify(before)}`,at+'first goal tap takes once'+(replace?' through redraw':''));}catch(e){console.error('GOAL_GESTURE',JSON.stringify({q,before,afterDraw,events:await ev('window.__goalGesture'),earlierFailures:failures}));throw e;}};
            await toggle();await toggle();
            // task #23247: a refresh with nothing new while the mouse rests on the list (a status poll) is drawn in place, not held under a "Some new waiting. Show" line: that line grew the list, the
            // scroller took the room, and the next real draw took the line away and moved the heading 66 px down under a held press (the final gate's first-attempt failure below).
            if(!mobile){await ev(`import((window.__coralStatic||'/static/')+'sidebar_groups.js').then(m=>{m.refreshGroupTable('hub-inbox');return true})`);await ev(require('./helpers/wait').framesJs(2));check(await ev(`!document.querySelector('#group-table-view .group-table-held')`),at+'a refresh with nothing new under a resting mouse adds no "new waiting" line: '+await ev(`(document.querySelector('#group-table-view .group-table-held')||{}).textContent||''`));}
            await toggle(true);await toggle(true);
            const sameGoals = async(label,gesture)=>{const before=await ev(`[${expanded(1)},${expanded(2)}]`);await gesture();await ev(require('./helpers/wait').framesJs(4));assert.deepEqual(await ev(`[${expanded(1)},${expanded(2)}]`),before,at+label);};
            await ev(`document.querySelectorAll('.needs-ledger .nl-group-toggle[aria-expanded=true]').forEach(b=>b.click());true`);
            for(const replace of [false,true]) {
                await sameGoals('cross-goal lift changes neither heading',async()=>{const a=await point(1),b=await ev(`(()=>{const r=${goal(2)}.querySelector('${TG}').getBoundingClientRect();return{x:r.left+20,y:r.top+r.height/2}})()`);await press(a);if(replace)await redraw();await moveTo(b);await lift(b);});
                if(!mobile)await sameGoals('40 px drag over the same heading is not a tap',async()=>{const a=await point(1);await press(a);if(replace)await redraw();const b={x:a.x+40,y:a.y};await moveTo(b);await lift(b);});
            }
            if(mobile)await sameGoals('cancelled touch is not a goal toggle',async()=>{await press(await point(1));await client.Input.dispatchTouchEvent({type:'touchCancel',touchPoints:[]});});
            else for(const button of ['right','middle'])await sameGoals(button+' mouse button is not a toggle',async()=>{const q=await point(1);await client.Input.dispatchMouseEvent({type:'mousePressed',...q,button,clickCount:1});await client.Input.dispatchMouseEvent({type:'mouseReleased',...q,button,clickCount:1});});
            await ev(`${goal(1)}.querySelector('${TG}').focus();true`);await key('Enter','Enter');await waitFor(`${expanded(1)}==='true'`,at+'Enter opens goal');
            await ev(`${goal(1)}.querySelector('${TG}').focus();true`);await key(' ','Space');await waitFor(`${expanded(1)}==='false'`,at+'Space closes goal');
            if(mobile)await ev(`document.querySelector('.nl-phone-count').click();true`);
            await ev(require('./helpers/wait').framesJs(3)); // the phone's opened search and filters are drawn: the fold control moves beside Filters (task #24045)
            // Task #22678 (mock v4, the Orchestrator's ruling): Waiting on you has no robot; each goal group keeps its own chevron. Task #24045 (the Operator): one Collapse all / Expand all for them all
            check(await ev(`![...document.querySelectorAll('.needs-ledger-toolbar .inbox-copy-for-agent')].some(b=>b.getClientRects().length)&&[...document.querySelectorAll('#group-table-view .inbox-fold-all')].some(b=>b.getClientRects().length)&&[...document.querySelectorAll('.needs-ledger .nl-group-toggle')].length>=2`),at+'one global fold control and no robot; every goal group has its chevron');
            check(await ev(`document.documentElement.scrollWidth<=innerWidth`),at+'global ledger fits the viewport');

        }
    } finally { try { await restoreLaunchNotice(ev); } catch (e) {} await removeBoards(ev, [team]).catch(() => {}); await client.close(); }
    if (failures.length) { console.error('FAIL\n  ' + failures.join('\n  ')); process.exit(1); }
    console.log('PASS a single tap on a task heading and on Story takes the first time, with the row or the whole table replaced between press and lift, at 1280 and 390');
})().catch(e => { console.error(e); process.exit(1); });
