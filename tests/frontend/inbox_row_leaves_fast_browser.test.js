// Task #24040: an answered row leaves at once (under 150 ms from the click) although the pointer stays on it. Real mouse press and release on the row's choice; the server clears the agent's wait while it answers, so the feed's update lands 30 ms before the answer's response does (as the real route does).
// Before: the feed's update that removes the row came under the resting pointer and was held (up to 2 s), so the row stayed after the button greyed and the toast showed (Beta Tester, task #24000).
// The press-guard suites (needs_full_width's hover part, needs_hover_leave, inbox_answer_live_update) cover the other side: an unrelated redraw does not slide a row under the pointer.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;
const { coralReady } = require('./helpers/wait');

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const { Input } = client;
    const shot = require('./helpers/browser_shot')(Page);
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD }); await Emulation.setFocusEmulationEnabled({ enabled: true });
        for (const [w, h, mobile] of [[1280, 900, false]]) { // a resting pointer is a desktop thing
            await Emulation.setDeviceMetricsOverride({ width: w, height: h, deviceScaleFactor: 1, mobile }); await Emulation.setTouchEmulationEnabled({ enabled: mobile });
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install();
            await coralReady(ev);
            await ev(`localStorage.removeItem('coral.inbox.tab'); window.__answers = []; window.__multi = false;
                const real = window.fetch; window.fetch = (u, o = {}) => { const url = String(u), m = (o.method || 'GET').toUpperCase();
                    if (m === 'POST' && /\\/answer-prompt$/.test(url)) { window.__answers.push(JSON.parse(o.body)); return Promise.resolve(new Response(JSON.stringify({ ok: true }), { headers: { 'content-type': 'application/json' } })); }
                    if (m === 'GET' && /\\/api\\/sessions\\/live\\/[^/]+\\/chat\\?/.test(url)) return Promise.resolve(new Response(JSON.stringify({ messages: [], total: 0, prompt_options: { question: 'Pick a color:', ask_id: 'ask-1', multi: window.__multi, options: [{ n: 1, label: 'Red', action: 'select' }, { n: 2, label: 'Blue', action: 'select' }, { n: 3, label: 'Always pick Red from now on', action: 'select' }] } }), { headers: { 'content-type': 'application/json' } }));
                    return real(u, o); };
                const entry = window.__m.entry.bind(window.__m); window.__waiting = true; window.__m.entry = a => ({ ...entry(a), board_job_title: 'QA Engineer', waiting_for_input: a && a.session_id === 'qb-id' ? true : window.__waiting, waiting_kind: a && a.session_id !== 'qb-id' && !window.__waiting ? '' : 'permission', waiting_summary: a && a.session_id !== 'qb-id' && !window.__waiting ? '' : 'Wants to know: Pick a color' });
                window.__m.add('qa', 'A', 4, { sleeping: false, board_project: 'team-a', session_id: 'qa-id' }); window.__m.add('qb', 'B', 5, { sleeping: false, board_project: 'team-a', session_id: 'qb-id' }); true`);
            await waitFor(`(window.__qaState && window.__qaState.liveSessions || []).length === 2`, `${w}: the two agents`, 8000);
            await ev(`window.__qaState.liveSessions = window.__qaState.liveSessions.map(s => ({ ...s, ...window.__m.entry(window.__m.agents[s.session_id]) })); import((window.__coralStatic || '/static/') + 'inbox_tab.js').then(m => m.updateInboxTab()); true`);
            await waitFor(`document.getElementById('nav-tab-hub-inbox-badge').textContent === '2'`, `${w}: two waiting`, 8000);
            await ev(`window.switchNavTab('hub-inbox'); import((window.__coralStatic || '/static/') + 'inbox_tab.js').then(m => m.selectInboxTab('needs')).then(() => true)`); // as the real entries do (app_actions, phone_drawer, goal_view, saved): the Inbox tab is shown first, which mounts its hooks (#14447)
            await waitFor(`document.getElementById('group-table-view').dataset.group === 'hub-inbox:needs' && document.querySelectorAll('#group-table-view .inbox-answer').length === 4`, `${w}: both rows' two choices`, 12000);
            await new Promise(r => setTimeout(r, 600)); // sleep-ok: the buttons are armed (the table has settled) before a press
            const rowAt = await ev(`(() => { const r = document.querySelector('#group-table-view .nl-row').getBoundingClientRect(); return { x: Math.round(r.left + 60), y: Math.round(r.top + r.height / 2) }; })()`);
            await Input.dispatchMouseEvent({ type: 'mouseMoved', x: rowAt.x, y: rowAt.y }); await new Promise(r => setTimeout(r, 400)); // sleep-ok: the pointer events reach the page
            const rowOf = name => `[...document.querySelectorAll('#group-table-view .nl-row')].find(r => r.textContent.includes('${name}'))`; // the rows of the agents named qa and qb (neither name is part of the other)
            const BUDGET = 150 * (Number(process.env.CDP_CPU_THROTTLE) || 1); // 150 ms at full speed; a stress run slows the CPU (--cpu-throttle) and the budget grows with it, as the runner's contract says (needs_busy_perf, comments_scale; task #27593)
            const pos = await ev(`(() => { const b = ${rowOf('qa')}.querySelector('.inbox-answer[data-n="1"]').getBoundingClientRect(); return { x: Math.round(b.left + b.width / 2), y: Math.round(b.top + b.height / 2) }; })()`);
            await ev(`window.__stopAfterAnswer = true; const post = window.fetch; window.fetch = (u, o = {}) => { let r = post(u, o); if ((o.method || 'GET').toUpperCase() === 'POST' && /\\/answer-prompt$/.test(String(u))) r = r.then(resp => new Promise(done => {  window.__waiting = false; window.__qaState.liveSessions = window.__qaState.liveSessions.map(s => ({ ...s, ...window.__m.entry(window.__m.agents[s.session_id]) })); import((window.__coralStatic || '/static/') + 'inbox_tab.js').then(m => m.updateInboxTab()); setTimeout(() => done(resp), 30); })); return r; }; window.__gone = null; new MutationObserver(() => { if (window.__gone === null && ![...document.querySelectorAll('#group-table-view .nl-row')].some(r => r.textContent.includes('qa') && !r.textContent.includes('qb'))) window.__gone = performance.now(); }).observe(document.getElementById('group-table-view'), { childList: true, subtree: true }); true`);
            await Input.dispatchMouseEvent({ type: 'mouseMoved', x: pos.x, y: pos.y }); await new Promise(r => setTimeout(r, 200)); // sleep-ok: the pointer rests on the choice
            const t0 = await ev(`performance.now()`);
            await Input.dispatchMouseEvent({ type: 'mousePressed', x: pos.x, y: pos.y, button: 'left', clickCount: 1 }); await Input.dispatchMouseEvent({ type: 'mouseReleased', x: pos.x, y: pos.y, button: 'left', clickCount: 1 });
            await waitFor(`window.__answers.length === 1 && window.__gone !== null`, `${w}: the answer is sent and the row leaves`, 8000);
            const took = Math.round(await ev(`window.__gone`) - t0);
            await new Promise(r => setTimeout(r, 300)); // sleep-ok: the pointer is still on the table
            assert.ok(took < BUDGET, `${w}: the answered row left ${took} ms after the click with the pointer on it (budget ${BUDGET} ms)`);
            assert.ok(await ev(`!!${rowOf('qb')}`), `${w}: the other waiting agent's row stays`);
            console.log(`${w}: answered row gone ${took} ms after the click, pointer kept on it`);
            await Input.dispatchMouseEvent({ type: 'mouseMoved', x: 4, y: 4 });
            console.log('inbox_row_leaves_fast_browser: ok');
        }
    } finally { await client.close(); }
})().catch(e => { console.error(e); process.exitCode = 1; });
