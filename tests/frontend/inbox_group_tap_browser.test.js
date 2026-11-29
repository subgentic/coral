// #22192 / #14483: preserve the Story gesture matrix on supported team-scoped Needs task groups.
// Global Needs uses goal headings: real pointer/remount, drag/cancel, keyboard and bulk fold checks remain there.
// Task #22535 (mock v4): a global goal heading is the shared row; its number is the title's .ir-id ('#1'), the old .nl-goal-id is gone.
const assert = require('node:assert/strict');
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
    const check = (ok, what) => { if (!ok) failures.push(what); };
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD }); await Page.addScriptToEvaluateOnNewDocument({ source: "localStorage.removeItem('coral-inbox-group-review-goal');localStorage.removeItem('coral-inbox-group-mode'); localStorage.removeItem('coral-inbox-task-open');" });
        for (const [w, h, mobile] of [[1280, 900, false], [390, 844, true]]) {
            const at = `${w}: `;
            const snap = async name => { const dir = process.env.CORAL_SCREENSHOT_DIR; if (!dir) return; fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(`${dir}/group-tap-${name}-${w}.png`, Buffer.from((await Page.captureScreenshot({ format: 'png' })).data, 'base64')); };
            await Emulation.setDeviceMetricsOverride({ width: w, height: h, deviceScaleFactor: 1, mobile }); await Emulation.setTouchEmulationEnabled({ enabled: mobile });
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await quietLaunchNotice(Page, ev, BASE + '/'); /* the unseen first-run notice sits in the phone Inbox pane now (#16460) and shifts what these measure: acked on the test server */ await install(); await coralReady(ev, 'startup', 'settings');
            await ev(`fetch('/api/board/${team}/subscribe', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ subscriber_id: 'Dev', job_title: 'Developer' }) }).then(r => r.status)`);
            await ev(`(() => { const original = window.fetch.bind(window), json = b => Promise.resolve(Response.json(b)), hex = n => n.toString(16).padStart(64, '0');
                const file = (n, name, goal, task) => ({ id: hex(n), name, uri: 'coral://artifacts/' + hex(n), produced_by: 'Developer', session_id: 'p' + n, created_at: new Date(Date.now() - n * 60000).toISOString(), media_type: 'text/markdown', available: true, tags: ['for review'], goal_id: goal || null, goal_title: goal ? 'Threaded Needs you' : '', task_id: task || null, task_title: task === 11 ? 'Build the story' : task === 12 ? 'Write the docs' : '', series_id: 's' + n, version: 1 });
                window.__rows = [file(1, 'Story one.md', 1, 11), file(2, 'Story two.md', 1, 11), file(3, 'Docs draft.md', 2, 12), file(4, 'Goal level.md', 1, 0), file(5, 'Loose file.md', 0, 0)];
                window.__asks = [{ board: '${team}', kind: 'ask', id: 71, asker: 'Developer', text: 'Which docs format do you want?', cut: false, at: new Date(Date.now() - 30000).toISOString(), buttons: [], goal_id: 2, goal_title: 'Threaded Needs you', task_id: 12, task_title: 'Write the docs' },
                    { board: '${team}', kind: 'ask', id: 72, asker: 'Developer', text: 'Unrelated question with no goal', cut: false, at: new Date(Date.now() - 20000).toISOString(), buttons: [] }];
                window.fetch = (url, opts = {}) => { const u = new URL(String(url), location.href); if (u.pathname === '/api/team-artifacts') return json(window.__reviewFixturePage(u, location.href, { '${team}': window.__rows })); if (u.pathname === '/api/operator-asks') return json(window.__asks); return original(url, opts); }; return true; })()`);
            await ev(`window.openTeamPage('${team}', {tab:'needs'});true`);
            await waitFor(`document.querySelectorAll('#team-panel-needs tbody tr.dt-row').length >= 7`, `${at}the seven items`, 20000);
            check(await ev(`document.querySelectorAll('.dt-group-task').length`) === 0, `${at}with Group by goal off there are no task headings`);

            // the thread read is answered by the page
            await ev(`(() => { const prev = window.fetch.bind(window), at = n => new Date(Date.now() - n * 60000).toISOString(); window.__threadCalls = []; window.__threadFail = false;
                const E = [ { kind: 'task_event', id: 'e1', event: 'created', at: at(120) }, { kind: 'ask', id: 'a1', asker: 'Developer', line: 'Which docs format do you want?\\u202eevil', state: 'open', at: at(100) },
                    { kind: 'file', id: 'f1', name: 'Docs\\u200bdraft.md', by: 'Developer', state: 'in review', at: at(90) }, { kind: 'reply', id: 'r1', from: 'Developer', text: 'I wrote a first draft\\u202e, tell me what is missing\\u200b', at: at(80) },
                    { kind: 'decision', id: 'd1', action: 'changes', actor: 'operator', item_kind: 'file', title: 'Docs draft.md', note: 'Add a section for the phone', at: at(70) },
                    { kind: 'reply', id: 'r2', from: 'Developer', text: 'Added the phone section', at: at(60) }, { kind: 'file', id: 'f2', name: 'Docs draft v2.md', by: 'Developer', state: 'in review', at: at(50) },
                    { kind: 'decision', id: 'd2', action: 'approve', actor: 'operator', item_kind: 'file', title: 'Docs draft v2.md', note: '', at: at(40) }, { kind: 'reply', id: 'r3', from: 'Developer', text: 'Merged', at: at(30) },
                    { kind: 'decision', id: 'd3', action: 'answer', actor: 'operator', item_kind: 'question', title: 'Which docs format do you want?', asker: 'Developer', note: '@Developer Markdown', at: at(20) },
                    { kind: 'reply', id: 'r4', from: 'Developer', text: 'Thanks, shipping it', at: at(10) }, { kind: 'task_event', id: 'e2', event: 'done', at: at(5) } ];
                window.fetch = (url, opts = {}) => { const u = new URL(String(url), location.href); if (u.pathname !== '/api/thread') return prev(url, opts);
                    window.__threadCalls.push(u.search);
                    if (window.__threadFail) return Promise.resolve(new Response('{}', { status: 500 }));
                    const after = u.searchParams.get('after'), desc = [...E].reverse();
                    return Promise.resolve(Response.json(after ? { entries: desc.slice(10), more: false, cursor: '' } : { entries: desc.slice(0, 10), more: true, cursor: 'c1' })); };
                return true; })()`);
            // Group by goal on, through the Filters panel
            await ev(`document.getElementById('inbox-needs-toggle').click(); true`);
            await waitFor(`!!document.querySelector('.inbox-group-review-toggle') && document.querySelector('.inbox-group-review-toggle').getClientRects().length > 0`, `${at}the option shows`, 8000);
            await ev(`(()=>{const s=document.querySelector('.inbox-group-review-toggle select');s.value='task';s.dispatchEvent(new Event('change',{bubbles:true}))})(); true`);
            await ev(`document.getElementById('inbox-needs-toggle').click(); true`);
            await waitFor(`document.querySelectorAll('.dt-group-task').length === 2`, `${at}two task headings`, 10000);
            const heading = n => `[...document.querySelectorAll('.dt-group-task')].find(tr => tr.textContent.includes('Task #${n}'))`;
            const place = async (n, which, pair = false) => {
                const sel = which === 'story' ? '.dt-group-story' : '.dt-group-toggle';
                await ev(`(() => { const h = ${heading(n)}, b = h && h.querySelector(${JSON.stringify(sel)}); if (!b) return false; b.scrollIntoView({ block: 'center', behavior: 'instant' });
                    // the two headings are measured with no scrolling between them, so centre the pair, not the one: with a few rows between them (a phone's cards are tall) the other would sit under the sticky header
                    const o = ${heading(n === 11 ? 12 : 11)}, ob = o && o.querySelector(${JSON.stringify(sel)}); if (ob && ${pair}) { let sc = b.parentElement; while (sc && !(sc.scrollHeight > sc.clientHeight + 1 && /(auto|scroll)/.test(getComputedStyle(sc).overflowY))) sc = sc.parentElement; sc = sc || document.scrollingElement;
                        const top = Math.min(b.getBoundingClientRect().top, ob.getBoundingClientRect().top), bottom = Math.max(b.getBoundingClientRect().bottom, ob.getBoundingClientRect().bottom), head = (document.querySelector('.main-content') || document.body).getBoundingClientRect().top;
                        sc.scrollBy(0, (top + bottom) / 2 - (Math.max(head, 0) + innerHeight) / 2); }
                    return true; })()`);
                let last = '', same = 0, q = null;
                for (let i = 0; i < 60 && same < 3; i++) {
                    await new Promise(r => setTimeout(r, 50)); // sleep-ok: the layout settles (the table draws again a moment after a toggle)
                    q = await ev(`(() => { const h = ${heading(n)}, b = h && h.querySelector(${JSON.stringify(sel)}); if (!b) return null; const r = b.getBoundingClientRect(); return { x: r.left + (${JSON.stringify(which)} === 'story' ? r.width / 2 : 40), y: r.top + r.height / 2 }; })()`);
                    const key = q ? `${Math.round(q.x)},${Math.round(q.y)}` : ''; same = key && key === last ? same + 1 : 0; last = key;
                }
                return q;
            };
            const press = async q => { if (mobile) await client.Input.dispatchTouchEvent({ type: 'touchStart', touchPoints: [{ x: q.x, y: q.y }] }); else { await client.Input.dispatchMouseEvent({ type: 'mouseMoved', x: q.x, y: q.y }); await client.Input.dispatchMouseEvent({ type: 'mousePressed', x: q.x, y: q.y, button: 'left', clickCount: 1 }); } };
            const lift = async q => { if (mobile) await client.Input.dispatchTouchEvent({ type: 'touchEnd', touchPoints: [] }); else await client.Input.dispatchMouseEvent({ type: 'mouseReleased', x: q.x, y: q.y, button: 'left', clickCount: 1 }); };
            const state = (n, which) => ev(`${which === 'story' ? `${heading(n)}.querySelector('.dt-group-story').getAttribute('aria-pressed')` : `${heading(n)}.querySelector('.dt-group-toggle').getAttribute('aria-expanded')`}`);
            const oneTap = async (n, which, replace) => {
               
                const q = await place(n, which); const before = await state(n, which);
                await press(q);
                if (replace === 'rows') await ev(`(() => { const tr = ${heading(n)}; tr.replaceWith(tr.cloneNode(true)); return true; })()`); // the heading row is a new element (no listeners)
                if (replace === 'inbox') await ev(`import((window.__coralStatic || '/static/') + 'inbox_sidebar.js').then(m => { m.showTeamNeeds(document.querySelector('#team-panel-needs'),'${team}'); return true; })`); // the Inbox itself draws its table again (a real product path: the table is replaced, not cloned)
                if (replace === 'table') await ev(`(() => { const w = document.querySelector('.inbox-needs-results'); w.replaceWith(w.cloneNode(true)); return true; })()`); // the WHOLE table is a new element, as a real refresh makes it
                const remountHit = replace === 'inbox' ? await ev(`(()=>{const b=${heading(n)}?.querySelector(${JSON.stringify(which === 'story' ? '.dt-group-story' : '.dt-group-toggle')}),r=b?.getBoundingClientRect();return{rect:r&&{x:r.x,y:r.y,w:r.width,h:r.height},hit:document.elementFromPoint(${q.x},${q.y})?.outerHTML}})()`) : null;
                await lift(q);
                return waitFor(`(() => { const tr = ${heading(n)}; const v = ${which === 'story' ? `tr.querySelector('.dt-group-story').getAttribute('aria-pressed')` : `tr.querySelector('.dt-group-toggle').getAttribute('aria-expanded')`}; return v !== ${JSON.stringify(before)}; })()`, `${at}one tap on the ${which} control (${replace || 'no redraw'}) changes it`, 6000).then(() => true, () => { console.error('TEAM_GESTURE',JSON.stringify({w,n,which,replace,q,before,remountHit}));return false; });
            };
            // 1) one plain tap on each control, no retry
            check(await oneTap(11, 'toggle', ''), `${at}one tap shuts the task's items`);
            check(await oneTap(11, 'toggle', ''), `${at}one tap opens them again`);
            check(await oneTap(11, 'story', ''), `${at}one tap turns the story on`);
            check(await oneTap(11, 'story', ''), `${at}one tap turns it off`);
            // 2) the heading row replaced between the press and the lift (the UI/UX case), then the WHOLE table (UI Reviewer's)
            for (const replace of ['rows', 'table', 'inbox']) {
                check(await oneTap(11, 'toggle', replace), `${at}a tap with the ${replace} replaced between press and lift still shuts the items`);
                check(await oneTap(11, 'toggle', replace), `${at}and another opens them again (${replace})`);
                check(await oneTap(11, 'story', replace), `${at}a tap on Story with the ${replace} replaced still turns the story on (${replace})`);
                check(await oneTap(11, 'story', replace), `${at}and another turns it off (${replace})`);
            }
            check(await ev(`document.querySelectorAll('.dt-group-task').length`) === 2 && await state(11, 'toggle') === 'true', `${at}the table is whole and Task #11 is open at the end`);
            { // #22056: the expand-all / collapse-all icon beside the robot folds and opens every heading, named for what it does next
                const fold = () => ev(`(() => { const b = document.querySelector('.inbox-fold-all'), r = b && b.getBoundingClientRect(); return b && { hidden: b.hidden, label: b.getAttribute('aria-label'), icon: b.querySelector('.material-icons').textContent, open: [...document.querySelectorAll('.dt-group-toggle')].map(t => t.getAttribute('aria-expanded')), w: Math.round(r.width), h: Math.round(r.height), robot: !!document.querySelector('.inbox-copy-for-agent'), next: b.previousElementSibling && b.previousElementSibling.classList.contains('inbox-copy-for-agent') }; })()`);
                const press = async open => { await ev(`document.querySelector('.inbox-fold-all').click(); true`); await waitFor(`[...document.querySelectorAll('.dt-group-toggle')].length > 0 && [...document.querySelectorAll('.dt-group-toggle')].every(t => t.getAttribute('aria-expanded') === '${open}')`, `${at}every heading ${open ? 'open' : 'shut'}`, 8000); };
                let f = await fold();
                check(!!f && !f.hidden && f.robot && f.next, `${at}the robot and the fold icon are in the toolbar, the icon right after the robot ${JSON.stringify(f)}`);
                if (mobile) check(f.w >= 44 && f.h >= 44, `${at}a 44 px target ${f.w + "x" + f.h}`);
                if (f.label === 'Expand all goal groups') await press(true);
                f = await fold(); check(f.label === 'Collapse all goal groups' && f.icon === 'unfold_less', `${at}everything is open: the icon says Collapse all goal groups (unfold_less) ${JSON.stringify(f)}`);
                await press(false); f = await fold(); check(f.label === 'Expand all goal groups' && f.icon === 'unfold_more', `${at}one press folds every heading and the icon says Expand all goal groups (unfold_more) ${JSON.stringify(f)}`);
                await press(true); f = await fold(); check(f.label === 'Collapse all goal groups' && f.open.every(x => x === 'true'), `${at}one press opens every heading again ${JSON.stringify(f)}`);
            }
            // 2b) QA's two guards: a tap is a press and a lift on the SAME control, within the tap distance. A lift over another group's control, or after a drag past the distance, toggles nothing.
            const moveTo = async q => { if (mobile) await client.Input.dispatchTouchEvent({ type: 'touchMove', touchPoints: [{ x: q.x, y: q.y }] }); else await client.Input.dispatchMouseEvent({ type: 'mouseMoved', x: q.x, y: q.y, button: 'left', buttons: 1 }); };
            const swapTable = () => ev(`(() => { const w = document.querySelector('.inbox-needs-results'); w.replaceWith(w.cloneNode(true)); return true; })()`);
            const unchanged = async (what, run) => {
                const before = JSON.stringify([await state(11, 'toggle'), await state(12, 'toggle'), await state(11, 'story'), await state(12, 'story')]);
                await run();
                await new Promise(r => setTimeout(r, 700)); // sleep-ok: a toggle the guard failed to stop would have happened by now
                const after = JSON.stringify([await state(11, 'toggle'), await state(12, 'toggle'), await state(11, 'story'), await state(12, 'story')]);
                check(before === after, `${at}${what}: nothing toggled (before ${before}, after ${after})`);
            };
            // V4 message boxes make expanded phone groups taller than the viewport. Collapse the first group so both guard targets are genuinely visible.
            if (mobile) for (const n of [11, 12]) if (await state(n, 'toggle') === 'true') check(await oneTap(n, 'toggle', ''), `${at}collapse Task #${n} before the two-target gesture guards`);
            for (const which of ['toggle', 'story']) {
                await unchanged(`a press on Task #11's ${which} control and a lift over Task #12's (the table swapped between)`, async () => { const a = await place(11, which, true); const b = await ev(`(() => { const h = ${heading(12)}, c = h && h.querySelector(${JSON.stringify(which === 'story' ? '.dt-group-story' : '.dt-group-toggle')}); const r = c.getBoundingClientRect(); return { x: r.left + (${JSON.stringify(which)} === 'story' ? r.width / 2 : 40), y: r.top + r.height / 2, onScreen: r.top > 0 && r.bottom < innerHeight }; })()`); check(b.onScreen, `${at}Task #12's ${which} control is on screen with Task #11's (no scrolling between the two measures)`); await press(a); await swapTable(); await moveTo(b); await lift(b); });
                if (!mobile) await unchanged(`a drag of 40 px from Task #11's ${which} control before the lift (the table swapped between)`, async () => { const a = await place(11, which); await press(a); await swapTable(); const far = { x: a.x + 40, y: a.y }; await moveTo(far); await lift(far); });
            }
            if (mobile) for (const n of [11, 12]) if (await state(n, 'toggle') === 'false') check(await oneTap(n, 'toggle', ''), `${at}restore Task #${n} after the two-target gesture guards`);
            // (the id match in the pointer path is not separately observable: two controls are always more than the 12 px tap distance apart, so the distance guard already refuses a lift over another one; the mutant that drops only the id match is equivalent)
            // 2c) UI Reviewer's MUST: only the PRIMARY button taps (a right or middle click did not press the button before), and a gesture the pointer path refuses also loses the click the browser sends for it
            if (!mobile) {
                for (const which of ['toggle', 'story']) for (const button of ['right', 'middle']) {
                    await unchanged(`a ${button} click on Task #11's ${which} control`, async () => { const a = await place(11, which); await client.Input.dispatchMouseEvent({ type: 'mouseMoved', x: a.x, y: a.y }); await client.Input.dispatchMouseEvent({ type: 'mousePressed', x: a.x, y: a.y, button, buttons: button === 'right' ? 2 : 4, clickCount: 1 }); await client.Input.dispatchMouseEvent({ type: 'mouseReleased', x: a.x, y: a.y, button, buttons: 0, clickCount: 1 }); });
                }
                // a drag that stays on the SAME wide control and is released over it (no redraw at all): the browser sends a click for it, and nothing toggles
                await unchanged(`a 40 px drag released over the same heading button (no redraw)`, async () => { const a = await place(11, 'toggle'); await press(a); const far = { x: a.x + 40, y: a.y }; await moveTo(far); await lift(far); });
            } else {
                await unchanged(`a touch that is cancelled (no redraw)`, async () => { const a = await place(11, 'toggle'); await press(a); await client.Input.dispatchTouchEvent({ type: 'touchCancel', touchPoints: [] }); });
            }
            check(await oneTap(11, 'toggle', ''), `${at}and a plain tap still works after the refused gestures`);
            check(await oneTap(11, 'toggle', ''), `${at}and again (back to open)`);
            // 3) the keyboard still works: Enter on the focused heading shuts it, Space opens it, and Enter on Story turns it on (a click with no pointer)
            const key = async (k, code) => { await client.Input.dispatchKeyEvent({ type: 'keyDown', key: k, code, windowsVirtualKeyCode: k === 'Enter' ? 13 : 32, text: k === 'Enter' ? '\r' : ' ' }); await client.Input.dispatchKeyEvent({ type: 'keyUp', key: k, code, windowsVirtualKeyCode: k === 'Enter' ? 13 : 32 }); };
            await ev(`${heading(11)}.querySelector('.dt-group-toggle').focus(); true`); await key('Enter', 'Enter');
            check(await waitFor(`${heading(11)}.querySelector('.dt-group-toggle').getAttribute('aria-expanded') === 'false'`, 'enter', 4000).then(() => true, () => false), `${at}Enter shuts the focused heading`);
            await ev(`${heading(11)}.querySelector('.dt-group-toggle').focus(); true`); await key(' ', 'Space');
            check(await waitFor(`${heading(11)}.querySelector('.dt-group-toggle').getAttribute('aria-expanded') === 'true'`, 'space', 4000).then(() => true, () => false), `${at}Space opens it again`);
            await ev(`${heading(11)}.querySelector('.dt-group-story').focus(); true`); await key('Enter', 'Enter');
            check(await waitFor(`${heading(11)}.querySelector('.dt-group-story').getAttribute('aria-pressed') === 'true'`, 'enter story', 4000).then(() => true, () => false), `${at}Enter turns the story on (and only once: no double toggle)`);
            check(await ev(`document.documentElement.scrollWidth - document.documentElement.clientWidth`) <= 0, `${at}no sideways scroll`);
            // Global Needs uses goal headings. Exercise the same real pointer and keyboard paths there.
            await ev(`window.switchNavTab('hub-inbox');import((window.__coralStatic||'/static/')+'inbox_tab.js').then(m=>m.selectInboxTab('needs')).then(()=>true)`);
            await waitFor(`document.querySelectorAll('.needs-ledger .nl-goal').length===2`,at+'two global goal headings');
            const goal = n=>`[...document.querySelectorAll('.needs-ledger .nl-goal')].find(h=>h.querySelector('.ir-title .ir-id')?.textContent==='#${n}')`;
            const expanded = n=>`${goal(n)}.querySelector('.nl-group-toggle').getAttribute('aria-expanded')`;
            const point = n=>ev(`(()=>{const b=${goal(n)}.querySelector('.nl-group-toggle');b.scrollIntoView({block:'center'});const r=b.getBoundingClientRect();return{x:r.left+20,y:r.top+r.height/2}})()`);
            const redraw = async()=>{await ev(`window.__goalBeforeRedraw=document.querySelector('.needs-ledger');delete document.querySelector('#group-table-view').dataset.drawn;import((window.__coralStatic||'/static/')+'sidebar_groups.js').then(m=>{m.openGroupTable('hub-inbox','needs');return true})`);await waitFor(`!window.__goalBeforeRedraw.isConnected&&document.querySelectorAll('.needs-ledger .nl-goal').length===2`,'the actual goal list was replaced');};
            await ev(`window.__goalGesture=[];for(const type of ['pointerdown','pointerup','pointercancel'])document.addEventListener(type,e=>{const b=e.target.closest?.('[data-group-control]');window.__goalGesture.push({type,x:e.clientX,y:e.clientY,key:b?.dataset.groupKey,control:b?.dataset.groupControl,target:e.target.className});},true);true`);
            const toggle = async (replace=false)=>{const before=await ev(expanded(1)),q=await point(1);await press(q);if(replace)await redraw();const afterDraw=await ev(`(()=>{const b=${goal(1)}.querySelector('.nl-group-toggle'),r=b.getBoundingClientRect(),hit=document.elementFromPoint(${q.x},${q.y});return{key:b.dataset.groupKey,rect:{x:r.x,y:r.y,w:r.width,h:r.height},hit:hit?.outerHTML,hitKey:hit?.closest('[data-group-control]')?.dataset.groupKey}})()`);await lift(q);try{await waitFor(`${expanded(1)}!==${JSON.stringify(before)}`,at+'first goal tap takes once'+(replace?' through redraw':''));}catch(e){console.error('GOAL_GESTURE',JSON.stringify({q,before,afterDraw,events:await ev('window.__goalGesture'),earlierFailures:failures}));throw e;}};
            await toggle();await toggle();await toggle(true);await toggle(true);
            const sameGoals = async(label,gesture)=>{const before=await ev(`[${expanded(1)},${expanded(2)}]`);await gesture();await ev(require('./helpers/wait').framesJs(4));assert.deepEqual(await ev(`[${expanded(1)},${expanded(2)}]`),before,at+label);};
            await ev(`document.querySelectorAll('.needs-ledger .nl-group-toggle[aria-expanded=true]').forEach(b=>b.click());true`);
            for(const replace of [false,true]) {
                await sameGoals('cross-goal lift changes neither heading',async()=>{const a=await point(1),b=await ev(`(()=>{const r=${goal(2)}.querySelector('.nl-group-toggle').getBoundingClientRect();return{x:r.left+20,y:r.top+r.height/2}})()`);await press(a);if(replace)await redraw();await moveTo(b);await lift(b);});
                if(!mobile)await sameGoals('40 px drag over the same heading is not a tap',async()=>{const a=await point(1);await press(a);if(replace)await redraw();const b={x:a.x+40,y:a.y};await moveTo(b);await lift(b);});
            }
            if(mobile)await sameGoals('cancelled touch is not a goal toggle',async()=>{await press(await point(1));await client.Input.dispatchTouchEvent({type:'touchCancel',touchPoints:[]});});
            else for(const button of ['right','middle'])await sameGoals(button+' mouse button is not a toggle',async()=>{const q=await point(1);await client.Input.dispatchMouseEvent({type:'mousePressed',...q,button,clickCount:1});await client.Input.dispatchMouseEvent({type:'mouseReleased',...q,button,clickCount:1});});
            await ev(`${goal(1)}.querySelector('.nl-group-toggle').focus();true`);await key('Enter','Enter');await waitFor(`${expanded(1)}==='true'`,at+'Enter opens goal');
            await ev(`${goal(1)}.querySelector('.nl-group-toggle').focus();true`);await key(' ','Space');await waitFor(`${expanded(1)}==='false'`,at+'Space closes goal');
            if(mobile)await ev(`document.querySelector('.nl-phone-count').click();true`);
            const tools=await ev(`(()=>{const b=document.querySelector('.inbox-fold-all'),r=b.getBoundingClientRect();return{w:r.width,h:r.height,next:b.previousElementSibling?.classList.contains('inbox-copy-for-agent')}})()`);
            check(tools.next&&(!mobile||tools.w>=44&&tools.h>=44),at+'global fold control follows the robot and has a touch target');
            await ev(`document.querySelector('.inbox-fold-all').click();true`);await waitFor(`[...document.querySelectorAll('.needs-ledger .nl-group-toggle')].every(b=>b.getAttribute('aria-expanded')==='true')`,at+'global Expand all');
            await ev(`document.querySelector('.inbox-fold-all').click();true`);await waitFor(`[...document.querySelectorAll('.needs-ledger .nl-group-toggle')].every(b=>b.getAttribute('aria-expanded')==='false')`,at+'global Collapse all');
            check(await ev(`document.documentElement.scrollWidth<=innerWidth`),at+'global ledger fits the viewport');

        }
    } finally { try { await restoreLaunchNotice(ev); } catch (e) {} await removeBoards(ev, [team]).catch(() => {}); await client.close(); }
    if (failures.length) { console.error('FAIL\n  ' + failures.join('\n  ')); process.exit(1); }
    console.log('PASS a single tap on a task heading and on Story takes the first time, with the row or the whole table replaced between press and lift, at 1280 and 390');
})().catch(e => { console.error(e); process.exit(1); });
