// The Goals folder on the shared Inbox row (goal #347, task #22407, the approved mock v4 "Unified Row Grammar"): a goal row carries "N/M tasks done" left of its team, a "Done when" strip
// opens under it, its tasks sit one level in and their files and questions two (30 px a level at a mouse), the team is the goal's alone, a collapsed goal draws only its row. Flat tasks lists
// every task at depth 0 with its team on each row and its goal in the context line. At 1280 the columns line up and a hover swaps Status and Time only; at 390 the strip carries Prog.
// Real goals and tasks on a throwaway board, files and questions stubbed on top. Drives Chrome over CDP through agent_view_harness.js.
const assert = require('node:assert/strict');
const { assertContextNumbers } = require('./helpers/context_numbers');
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;
const { coralReady, framesJs } = require('./helpers/wait');
const { removeBoards } = require('./helpers/board_cleanup');
const { swapTheme } = require('./helpers/theme');
const M = require('./helpers/inbox_row_measure');
const { assertGoalColumns } = require('./helpers/goals_compact_assert');
const { pickGoalView } = require('./helpers/goal_state_menu');
const team = 'grow-' + Date.now().toString(36);
// Measure glyph ranges, not transparent link padding extending beyond the wrapper.
const TEXT_BOUNDS = `(scope => [...document.querySelectorAll(scope + ' .ir-row .ir-title, ' + scope + ' .ir-row .ir-context')].flatMap(n => {
    const box = n.getBoundingClientRect(), walker = document.createTreeWalker(n, NodeFilter.SHOW_TEXT), bad = []; let text;
    while ((text = walker.nextNode())) { if (!text.textContent.trim()) continue; const range = document.createRange(); range.selectNodeContents(text);
        for (const r of range.getClientRects()) if (r.width && r.height && (r.top < box.top - 1 || r.bottom > box.bottom + 1 || r.left < box.left - 1 || r.right > box.right + 1)) bad.push({ cls: n.className, text: text.textContent, box: [box.left, box.top, box.right, box.bottom], glyph: [r.left, r.top, r.right, r.bottom] });
    } return bad;
}))`;


(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect(); const { Input } = client;
    const shot = require('./helpers/scene_shots')(Page);
    const T = '#group-table-view', S = `(window.__coralStatic || '/static/')`;
    const post = (path, body, method = 'POST') => ev(`fetch('/api/board/${team}${path}',{method:'${method}',headers:{'Content-Type':'application/json'},body:JSON.stringify(${JSON.stringify(body)})}).then(async r=>({status:r.status,body:await r.json().catch(()=>({}))}))`);
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        await Page.addScriptToEvaluateOnNewDocument({ source: `try { localStorage.removeItem('coral-goals-flat'); } catch (e) {}` });
        let G = null;
        for (const [w, h, mobile] of [[1280, 1300, false], [390, 2400, true]]) {
            const at = `${w} px: `;
            await Emulation.setDeviceMetricsOverride({ width: w, height: h, deviceScaleFactor: 1, mobile }); await Emulation.setTouchEmulationEnabled({ enabled: mobile });
            await Emulation.setEmulatedMedia({ features: [{ name: 'pointer', value: mobile ? 'coarse' : 'fine' }, { name: 'hover', value: mobile ? 'none' : 'hover' }] });
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev, 'startup', 'liveList', 'liveListLoaded', 'settings');
            if (!G) {
                for (const who of ['Orchestrator', 'Release Pilot', 'UI Dev', 'API Builder', 'Designer']) assert.equal((await post('/subscribe', { subscriber_id: who, job_title: who })).status, 200, `${who} joins`);
                G = {};
                for (const [k, title, driver] of [['a', 'Checkout flow refresh for Q4 launch', 'Orchestrator'], ['b', 'Usage alerts and billing webhooks', 'Release Pilot']]) {
                    const r = await post('/goals', { subscriber_id: 'Operator', title, outcome: 'x', done_when: `${title} is live and the checks are green`, driver });
                    assert.ok(r.body.id > 0, `goal ${k} created ` + JSON.stringify(r)); G[k] = r.body.id;
                }
                for (const [goal, title, who] of [['a', 'real one', 'UI Dev'], ['a', 'real two', 'API Builder'], ['a', 'real three', 'Designer'], ['b', 'real four', 'Release Pilot']]) assert.ok((await post('/tasks', { subscriber_id: 'Operator', title, goal_id: G[goal], assigned_to: who, description: 'x' })).status < 300, 'task created'); // the rollup counts real tasks; the rows below are stubbed
                G.t = { review: 412, active: 415, done: 418, blocked: 389 };
            }
            await ev(`(() => { const hex = n => n.toString(16).padStart(64, '0'), t0 = Date.now(), ago = m => new Date(t0 - m * 60000).toISOString() /* one clock for the stub's records: a read again returns the same facts, as a real board does (task #25755) */;
                const file = (n, name, m, goal, task, who, q) => ({ id: hex(n), name, media_type: /html$/.test(name) ? 'text/html' : 'text/markdown', size: 30, created_at: ago(m), task_id: task, source: 'upload', available: true, produced_by: who, tags: ['for review'], review_question: q, uri: 'coral://artifacts/' + hex(n), goal_id: goal, version: n === 1 ? 3 : 1 });
                const items = [file(1, 'checkout-mock-v3.html', 22, ${G.a}, ${G.t.review}, 'UI Dev', 'Updated cart totals bar at 390px. OK to ship?'), file(2, 'empty-cart-copy.md', 60, ${G.a}, ${G.t.done}, 'Designer', 'Do you approve the three short empty-state variants?')];
                const R = window.fetch, json = b => Promise.resolve(new Response(JSON.stringify(b), { status: 200, headers: { 'Content-Type': 'application/json' } }));
                window.fetch = (url, opts = {}) => { const u = new URL(String(url), location.href);
                    if (u.pathname === '/api/board/${team}/tasks' && u.searchParams.get('goal')) { const mk = (id, title, status, who, minutes) => ({ id, title, status, assigned_to: who, updated_at: ago(minutes), created_at: ago(minutes + 60) });
                        return json({ tasks: u.searchParams.get('goal') === '${G.a}' ? [mk(${G.t.review}, 'Cart summary responsive layout', 'review_pending', 'UI Dev', 14), mk(${G.t.active}, 'Promo code validation error states', 'in_progress', 'API Builder', 31), mk(${G.t.done}, 'Copy pass for empty cart screen', 'completed', 'Designer', 70)] : [mk(${G.t.blocked}, 'Rotate webhook signing key schedule', 'blocked', 'Release Pilot', 48)], next_cursor: '' }); }
                    if (u.pathname === '/api/operator-asks') return json(u.searchParams.get('state') === 'answered' ? { asks: [], next_cursor: '' } : [{ board: '${team}', kind: 'ask', id: 41, asker: 'Orchestrator', text: '@Operator Keep guest checkout enabled on the new mobile drawer?', at: ago(14), goal_id: ${G.a}, task_id: ${G.t.review} }]);
                    if (u.pathname === '/api/board/${team}/artifacts' && (opts.method || 'GET') === 'GET') return json({ project: '${team}', artifacts: items.filter(a => String(a.goal_id) === u.searchParams.get('goal')), has_more: false, next_cursor: '' });
                    return R(url, opts); }; return true; })()`);
            await ev(`(async () => { window.switchNavTab('hub-inbox'); const m = await import(${S} + 'inbox_tab.js'); await m.selectInboxTab('goals'); return true; })()`);
            await waitFor(`document.querySelectorAll('${T} .ir-goal').length >= 2`, `${at}two goal rows`, 20000);
            assert.equal(await ev(`[...document.querySelectorAll('${T} .goal-decision-head')].every(h => h.getAttribute('aria-expanded') === 'false')`), true, `${at}goals start collapsed on open (#30575)`);
            await ev(`[...document.querySelectorAll('${T} .goal-decision-head')].forEach(h => h.click()); true`);
            await waitFor(`document.querySelectorAll('${T} .ir-task').length >= 4`, `${at}the tasks of the open goals`, 20000);
            if (w === 1280) {
                await ev(`import(${S}+'kbd_areas.js').then(()=>true)`);
                await ev(`document.querySelector('${T} .ir-goal').focus();true`);
                for (const [key, code, vk] of [['.', 'Period', 190], ['Escape', 'Escape', 27]]) {
                    await Input.dispatchKeyEvent({type:'keyDown',key,code,windowsVirtualKeyCode:vk,...(key==='.'?{text:key}:{})});
                    await Input.dispatchKeyEvent({type:'keyUp',key,code,windowsVirtualKeyCode:vk});
                    if (key==='.') await waitFor(`[...document.querySelectorAll('[role=menu]')].some(m=>m.getClientRects().length>0)`, 'the focused goal row actions');
                }
                assert.ok(await ev(`document.activeElement.closest('${T} .ir-goal') !== null`), 'Escape restores the focused goal row');
            }

            await ev(framesJs(6));
            await assertGoalColumns(ev, T, w);
            assert.ok(await ev(`document.querySelectorAll('${T} .ir-task').length>=4 && document.querySelectorAll('${T} .gl-subject').length>=3`), `${at}all tasks, questions and files remain represented`);
            assert.equal(await ev(`document.querySelectorAll('${T} .ir-group .ir-team').length`),0, `${at}children inherit their goal's team`);
            assert.equal(await ev(`document.querySelectorAll('${T} .ir-brief').length`), 0, `${at}no Done when strip under an open goal: the head's second line holds it (task #24613)`);
            assert.ok(await ev(`[...document.querySelectorAll('${T} .ir-item .ir-ver')].some(v=>v.textContent==='version 1')`),`${at}file versions survive`);
            const head = `${T} .goal-decision-head`;
            await ev(`document.querySelector('${head}').click();true`);
            assert.equal(await ev(`document.querySelector('${head}').getAttribute('aria-expanded')`),'false',`${at}row background folds`);
            await ev(`document.querySelector('${head}').click();true`);
            assert.equal(await ev(`document.querySelector('${head}').getAttribute('aria-expanded')`),'true',`${at}row background expands`);
            for (const theme of ['dark','light']) { await swapTheme(ev,theme);await waitFor(`document.getAnimations().every(a=>a.playState!=='running')`,'drawn',5000);await assertGoalColumns(ev,T,w);await shot(`goals-shared-row-${w}-${theme}`); } await swapTheme(ev,'light');
            // Flat tasks: every task at depth 0, its team on each row and its goal in the context line
            await pickGoalView(ev, waitFor, 'flat'); // View's own menu picks the view (task #22888; was: View's panel, task #22678)
            await waitFor(`document.querySelectorAll('${T} .goal-decision-flat .ir-task').length >= 4`, `${at}Flat tasks lists every task`, 15000); await ev(framesJs(4));
            const flat = await ev(M.readRowsJs(`${T} .goal-decision-flat`));
            assert.ok(flat.every(r => r.depth === 0 && /ir-task/.test(r.cls)), `${at}every flat row is a task at depth 0`);
            if (!mobile) assert.ok(flat.every(r => r.team != null), `${at}every flat row names its team`);
            assert.ok(await ev(`[...document.querySelectorAll('${T} .goal-decision-flat .ir-task')].every(r => /#\\d+/.test(r.querySelector('.ir-refs')?.textContent || ''))`), `${at}each flat task links its goal in the context line`);
            if (!mobile) { // a repaint with the same facts keeps the flat rows' nodes (task #25755, the list base): each goal reads its tasks again and paints Flat tasks once more
                const reads = `window.__taskReads || 0`; // the suite stubs fetch: its reads are counted here, not in resource timing
                await ev(`(() => { if (!window.__countReads) { const f = window.fetch; window.__countReads = 1; window.fetch = (u, o) => { if (/\\/tasks\\?goal=/.test(String(u))) { window.__taskReads = (window.__taskReads || 0) + 1; return Promise.resolve(f(u, o)).finally(() => { window.__taskReadsDone = (window.__taskReadsDone || 0) + 1; }); } return f(u, o); }; } return true; })()`); const before = await ev(reads);
                await ev(`(() => { window.__flatRows = [...document.querySelectorAll('${T} .goal-decision-flat .ir-row')]; window.__flatRows.forEach(r => { r.__kept = 1; }); document.querySelector('${T} .goal-decision-flat').__kept = 1; document.dispatchEvent(new Event('coral:reviews-changed')); return true; })()`);
                await waitFor(`${reads} >= ${before} + 2 && (window.__taskReadsDone || 0) >= ${reads}`, `${at}the goals read their tasks again and the reads came back`, 8000); await ev(framesJs(4)); // then the paint that would rebuild the rows has run
                const kept = await ev(`(() => { const now = [...document.querySelectorAll('${T} .goal-decision-flat .ir-row')]; return { n: now.length, was: window.__flatRows.length, kept: now.every(r => r.__kept === 1), sameList: document.querySelector('${T} .goal-decision-flat')?.__kept === 1, reads: window.__taskReads }; })()`);
                assert.ok(kept.n === kept.was && kept.kept, `${at}a Flat tasks repaint with the same facts keeps every row: ${JSON.stringify(kept)}`);
            }
            if (!mobile) M.assertLinedUp(flat, `${at}flat: `); else { const phone=await ev(`(()=>{const rows=[...document.querySelectorAll('${T} .goal-decision-flat .ir-row')].filter(n=>n.checkVisibility());return rows.map(r=>{const b=r.getBoundingClientRect(),t=r.querySelector('.ir-title').getBoundingClientRect(),s=r.querySelector('.ir-status').getBoundingClientRect(),time=r.querySelector('.ir-time').getBoundingClientRect();return {h:b.height,fit:r.scrollWidth<=r.clientWidth+1,title:t.right<=b.right+1,status:s.top>=t.bottom-1,time:time.left>=b.left&&time.right<=b.right+1&&time.top>=b.top&&time.bottom<=b.bottom};});})()`);assert.ok(phone.length>=4&&phone.every(r=>r.h>=44&&r.fit&&r.title&&r.status&&r.time),`${at}Normal phone rows keep title, status and first-line time inside each row: `+JSON.stringify(phone)); };
            if (mobile) assert.ok(await ev(`[...document.querySelectorAll('${T} .goal-decision-flat .ir-refs .ir-link')].every(n => n.getBoundingClientRect().height >= 44)`), `${at}a goal link in a context line is a 44 px tap target on a phone`);
            await waitFor(`document.querySelector('#group-table-view .inbox-folder-toolbar .inbox-fold-all')?.hidden === true`, `${at}nothing folds in Flat tasks, so Collapse all is hidden (task #24045)`, 3000);
            assert.ok(await ev(`[...document.querySelectorAll('${T} .goal-decision-flat .ir-link .ir-flag')].every(f => { const p = document.createElement('i'); p.style.color = 'var(--text-muted)'; document.body.append(p); const want = getComputedStyle(p).color; p.remove(); return getComputedStyle(f).color === want; })`) && await ev(`[...document.querySelectorAll('${T} .goal-decision-flat .ir-task')].some(r => r.querySelector('.ir-flag'))`), `${at}each flat task's goal flag shares the muted reference colour`);
            await assertContextNumbers(ev, `goals flat ${w}`, { need: 1 });
            await shot(`goals-flat-tasks-${w}-light`);
            await pickGoalView(ev, waitFor, 'nested');
            await waitFor(`document.querySelectorAll('${T} .ir-goal').length >= 2 && !document.querySelector('${T} .goal-decision-flat:not([hidden])')`, `${at}back to Nested`, 8000);
            if (!mobile) { // a repaint with the same facts keeps an open goal's task rows (task #25793, the list base): each open goal reads its tasks again and paints its card once more
                const reads = `window.__taskReads || 0`, open = `${T} .goal-decision-card .ir-group:not([hidden]) > .ir-row`;
                await waitFor(`document.querySelectorAll('${open}').length >= 4 && (window.__taskReadsDone || 0) >= ${reads}`, `${at}both open goals draw their tasks`, 8000); await ev(framesJs(2));
                const before = await ev(reads);
                await ev(`(() => { window.__groupRows = [...document.querySelectorAll('${open}')]; window.__groupRows.forEach(r => { r.__kept = 1; }); document.dispatchEvent(new Event('coral:reviews-changed')); return true; })()`);
                await waitFor(`${reads} >= ${before} + 2 && (window.__taskReadsDone || 0) >= ${reads}`, `${at}the open goals read their tasks again and the reads came back`, 8000); await ev(framesJs(4)); // then the paint that would rebuild the rows has run
                const kept = await ev(`(() => { const now = [...document.querySelectorAll('${open}')]; return { n: now.length, was: window.__groupRows.length, kept: now.every(r => r.__kept === 1), heads: document.querySelectorAll('${T} .goal-decision-head').length, reads: window.__taskReads }; })()`);
                assert.ok(kept.n === kept.was && kept.kept, `${at}a Nested repaint with the same facts keeps every task row of an open goal: ${JSON.stringify(kept)}`);
            }
            console.log(`ok ${w}`);
        }
        console.log('PASS compact Goals v5 columns, Done when, inherited team and row expansion; unchanged Flat tasks grammar');
    } finally { await removeBoards(ev, [team]).catch(() => {}); await client.close(); }
})().catch(e => { console.error('FAIL', e); process.exit(1); });
