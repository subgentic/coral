// Task #26979 (v2.1.48 scroll walk, MUST 2): in Inbox > Goals scrolled to the middle, a goals refetch with nothing changed moved the list 72 px under the reader
// (scrollTop 539 -> 611, same scrollHeight, same anchor row). A refetch that changes nothing must not touch the list or its scroll. GET /api/goals is stood in with 60 active goals of one team;
// the refetch is forced as the page's own goals change counter does it (goals_feed.publishGoalsBrief, what the socket's handler calls), twice, as the walk saw.
// Task #26993 (the v2.1.48 phone scroll walk's M4): a goal below the reader that has new activity sorts to the top (newest first); the sections moved under the reader 224 to 3138 px.
// While the list is scrolled, the order stays as the reader left it and the row being read stays put; back at the top, the new order is applied.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const { removeBoards } = require('./helpers/board_cleanup');
const BASE = require('./test_base').BASE;
const { coralReady } = require('./helpers/wait');

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const { settle } = require('./helpers/wait').bind(ev);
    const team = 'goal-keep-' + Date.now().toString(36);
    const post = (path, body) => ev(`fetch(${JSON.stringify('/api/board/' + team + path)}, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(${JSON.stringify(body)}) }).then(r => r.json())`);
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install();
        await post('/subscribe', { subscriber_id: 'Dev', job_title: 'Dev' });
        for (let i = 0; i < 12; i++) { const g = await post('/goals', { title: 'Keep place goal ' + String(i).padStart(2, '0'), outcome: 'x', done_when: 'y', subscriber_id: 'Operator' }); for (let k = 0; k < 9; k++) await post('/tasks', { subscriber_id: 'Operator', title: 'Task ' + i + '.' + k, goal_id: g.id, assigned_to: 'Dev', description: 'd' }); }
        for (let i = 0; i < 3; i++) { const g = await post('/goals', { title: 'Finished goal ' + i, outcome: 'x', done_when: 'y', subscriber_id: 'Operator' }); await post(`/goals/${g.id}/close`, { state: 'done', reason: 'finished', subscriber_id: 'Operator' }); }
        for (const [width, height, mobile] of [[1280, 900, false], [390, 844, true]]) {
            const at = width + ': ';
            await Emulation.setDeviceMetricsOverride({ width, height, deviceScaleFactor: 1, mobile });
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev, 'startup', 'liveList', 'liveListLoaded', 'settings');
            await ev(`try { localStorage.setItem('coral-inbox-goals-filters', JSON.stringify({ state: '' })); } catch {} true`);
            await ev(`window.switchNavTab('hub-inbox'); true`);
            if (mobile) { await waitFor(`!!document.querySelector('.view-list select')`, at + 'the folder picker', 10000); await ev(`(() => { const s = document.querySelector('.view-list select'); s.value = 'goals'; s.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`); }
            else { await waitFor(`!!document.querySelector('.view-list-item[data-key="goals"]')`, at + 'the folders', 10000); await ev(`document.querySelector('.view-list-item[data-key="goals"]').click(); true`); }
            const ROWS = `[...document.querySelectorAll('#group-table-view .goal-decision-head')]`, ORDER = `[...document.querySelectorAll('#group-table-view .goal-decision-card')].filter(c => c.getClientRects().length).map(c => ({ key: c.dataset.goalKey, id: c.querySelector('[data-goal-id]')?.dataset.goalId, title: (c.querySelector('.goal-decision-head')?.textContent.match(/(?:Keep place|Finished) goal \\d+( moved)?/) || [''])[0] }))`;
            await waitFor(`(${ROWS}).length >= 12`, at + 'the goals list has its rows: ' + await ev(`document.querySelector('#group-table-view')?.textContent.slice(0, 300)`), 20000);
            await ev(`(() => { for (const h of [...document.querySelectorAll('#group-table-view .goal-decision-head')].slice(0, 2)) if (h.getAttribute('aria-expanded') !== 'true') h.click(); return true; })()`); // expand the top two goals above the reader so a late task grows the top card (#26979) and the list scrolls past 100px at 1280px
            const SC = `(() => { let e = (${ROWS})[0]; while (e && e.scrollHeight <= e.clientHeight + 1) e = e.parentElement; return e; })()`;
            await waitFor(`(() => { const h = (${SC}).scrollHeight; if (h !== window.__h) { window.__h = h; window.__hAt = Date.now(); } return Date.now() - window.__hAt > 1500; })()`, at + 'the rows are all drawn (the height stopped growing)', 15000);
            await ev(`(() => { const s = ${SC}; s.scrollTop = Math.round((s.scrollHeight - s.clientHeight) / 2); return s.scrollTop; })()`);
            await waitFor(`(() => { const s = ${SC}; return s.scrollTop > 100; })()`, at + 'scrolled to the middle');
            const look = () => ev(`(() => { const s = ${SC}, sr = s.getBoundingClientRect(), r = (${ROWS}).find(x => x.getBoundingClientRect().top >= sr.top + 40); return { top: s.scrollTop, h: s.scrollHeight, row: r && r.textContent.match(/Keep place goal \\d\\d/)[0], y: r && Math.round(r.getBoundingClientRect().top - sr.top), calls: 0 }; })()`);
            await ev(`window.__sets = 0; (() => { const s = ${SC}; const d = Object.getOwnPropertyDescriptor(Element.prototype, 'scrollTop'); Object.defineProperty(s, 'scrollTop', { get() { return d.get.call(this); }, set(v) { if (Math.abs(d.get.call(this) - v) >= 1) window.__sets++; window.__setTrace = (window.__setTrace || []).concat('v=' + v + ' was=' + d.get.call(this) + ' ' + new Error().stack.split('\\n').slice(2, 5).join(' | ')); d.set.call(this, v); }, configurable: true }); return true; })()`);
            await ev(`window.__calls = 0; window.__urls = []; const f = window.fetch; window.fetch = function (u, ...a) { if (/\\/api\\/goals(\\?|$)/.test(String(u))) { window.__calls++; window.__urls.push(String(u)); } return f.call(this, u, ...a); }; true`);
            const brief = seq => ev(`import((window.__coralStatic || '/static/') + 'goals_feed.js').then(m => { m.publishGoalsBrief({ [${JSON.stringify(team)}]: { open: 12, seq: ${seq} } }); return true; })`);
            await ev(`(() => { const now = Date.now.bind(Date); Date.now = () => now() + 61000; return true; })()`); // the open read is a minute old, as in the walk's three idle minutes
            const firstGoal = (await ev(`fetch('/api/board/${team}/goals').then(r => r.json())`)).goals?.[0]?.id; assert.ok(firstGoal, at + 'a goal to change');
            let seq = 1000;
            for (const changed of [false, true, 'reorder']) {
                const w = at + (changed === 'reorder' ? 'a goal below the reader moved to the top: ' : changed ? 'a goal above the reader changed: ' : 'nothing changed: ');
                const order = await ev(ORDER);
                const before = await look();
                await ev(`window.__sets = 0; window.__setTrace = []; window.__calls = 0; window.__urls = []; true`);
                let moved = null;
                if (changed === 'reorder') { // the last goal on screen, below the reader, is edited: its new time sorts it first
                    const last = order.filter(o => /Keep place goal/.test(o.title)).pop(); moved = last.key;
                    const res = await ev(`fetch('/api/board/${team}/goals/${last.id}', { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ title: ${JSON.stringify(last.title + ' moved')}, subscriber_id: 'Operator' }) }).then(r => r.status)`);
                    assert.ok(res < 300, w + 'the edit: ' + res);
                } else if (changed) await post('/tasks', { subscriber_id: 'Operator', title: 'A late task', goal_id: firstGoal, assigned_to: 'Dev', description: 'd' }); // the first goal is above the reader: its card grows
                await brief(++seq); await brief(++seq);
                await waitFor(`window.__calls >= 1`, w + 'the page read the goals again', 8000);
                await settle(1500, 600);
                const after = await look(), info = await ev(`({ sets: window.__sets, calls: window.__calls, urls: window.__urls, trace: window.__setTrace })`);
                // The reader keeps the row they are on where it was on the screen (the scroll number moves when the content above does: keep_place.js, task #26696); with nothing changed nothing moves at all.
                assert.ok(after.row === before.row && Math.abs(after.y - before.y) <= 1, w + 'the row being read stays where it was (to a pixel): ' + JSON.stringify({ before, after, info }));
                assert.equal(info.urls.filter(u => /^\/api\/goals\?limit=100/.test(u)).length, 1, w + 'the open goals were read once for the refetch, not twice: ' + JSON.stringify(info.urls));
                if (!changed) { assert.equal(after.top, before.top, w + 'the scroll number is the same'); assert.equal(info.sets, 0, w + 'nothing set the list\'s scrollTop: ' + JSON.stringify(info)); }
                if (changed === 'reorder') {
                    assert.deepEqual((await ev(ORDER)).map(o => o.key), order.map(o => o.key), w + 'while the list is scrolled the goals keep the order the reader left them in');
                    await ev(`(() => { const s = ${SC}; s.scrollTop = 0; s.dispatchEvent(new Event('scroll')); return true; })()`);
                    await waitFor(`(${ORDER})[0]?.key === ${JSON.stringify(moved)}`, w + 'back at the top, the goal with new activity is first: ' + JSON.stringify(await ev(ORDER).then(o => o.slice(0, 3))), 8000);
                }
            }
        }
        console.log('PASS a goals refetch keeps the list where the reader left it');
    } finally { await removeBoards(ev, [team]).catch(() => {}); await client.close(); }
})().catch(e => { console.error(e); process.exitCode = 1; });
