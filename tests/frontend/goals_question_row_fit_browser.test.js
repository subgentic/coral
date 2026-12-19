// A Goals row's long title ends before the owner beside it (task #27951 item 4, the 2026-12-19 Inbox beta walk): at 1440 an answered question under a goal's task drew its
// title under "Orchestrator". Every task, file and question row of an open goal is checked: no glyph of a title or context line reaches the agent, status or time cell to its right.
// A real goal and task on a throwaway board; the answered question is stubbed. Drives Chrome over CDP through agent_view_harness.js.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;
const { coralReady, framesJs } = require('./helpers/wait');
const { removeBoards } = require('./helpers/board_cleanup');
const team = 'qfit-' + Date.now().toString(36);
const LONG = 'Approve the packing list plan? Lead builds packing-list/index.html and README.md, I review, then approve the finished page and close the goal when it is all done';
// Each row's text glyphs against the left edge of the first visible cell to its right (agent, status, time): the overlap the walk saw.
const OVERLAPS = T => `(() => [...document.querySelectorAll('${T} .goal-decision-card .ir-row')].filter(r => r.checkVisibility()).flatMap(r => {
    const side = [...r.querySelectorAll('.ir-agent, .ir-status, .ir-time')].filter(n => n.checkVisibility() && n.getBoundingClientRect().width > 0).map(n => n.getBoundingClientRect());
    if (!side.length) return [];
    const rowTop = r.getBoundingClientRect().top, bad = [];
    for (const n of r.querySelectorAll('.ir-title, .ir-context')) { if (!n.checkVisibility()) continue;
        const w = document.createTreeWalker(n, NodeFilter.SHOW_TEXT); let t;
        while ((t = w.nextNode())) { if (!t.textContent.trim()) continue; const range = document.createRange(); range.selectNodeContents(t);
            const cell = n.getBoundingClientRect(); // a title cut by its ellipsis reports its whole text: what is drawn ends at the cell's edge
            for (const g of range.getClientRects()) { const right = Math.min(g.right, cell.right), on = side.filter(b => b.top < g.bottom - 1 && b.bottom > g.top + 1); // a cell on the same line as the glyph
                const wall = on.length ? Math.min(...on.map(b => b.left)) : Infinity; if (!g.width || right <= wall + 1) continue;
                const box = e => { const b = e?.getBoundingClientRect(); return b ? [Math.round(b.left), Math.round(b.right)] : null; };
                bad.push({ row: r.className, kids: r.dataset.kids || '', cell: n.className, text: t.textContent.slice(0, 40), glyphRight: Math.round(right), wall: Math.round(wall), top: Math.round(g.top - rowTop),
                    title: box(r.querySelector('.ir-title')), name: box(r.querySelector('.ir-title .ir-name')), agent: box(r.querySelector('.ir-agent')), cols: getComputedStyle(r).gridTemplateColumns });
                break;
            }
        }
    }
    return bad;
}))()`;

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const T = '#group-table-view', S = `(window.__coralStatic || '/static/')`;
    const post = (path, body) => ev(`fetch('/api/board/${team}${path}',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(${JSON.stringify(body)})}).then(async r=>({status:r.status,body:await r.json().catch(()=>({}))}))`);
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        await Page.addScriptToEvaluateOnNewDocument({ source: `try { localStorage.removeItem('coral-goals-flat'); localStorage.removeItem('coral-row-size'); } catch (e) {}` });
        await Emulation.setDeviceMetricsOverride({ width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
        await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev, 'startup', 'liveList', 'liveListLoaded', 'settings');
        for (const who of ['Orchestrator', 'Lead']) assert.equal((await post('/subscribe', { subscriber_id: who, job_title: who })).status, 200, `${who} joins`);
        const g = await post('/goals', { subscriber_id: 'Operator', title: 'Please make me a small packing list web app in a folder', outcome: 'x', done_when: 'The page works', driver: 'Orchestrator' });
        assert.ok(g.body.id > 0, 'goal created ' + JSON.stringify(g));
        const t = await post('/tasks', { subscriber_id: 'Operator', title: 'Please make me a small packing list web app in a folder', goal_id: g.body.id, assigned_to: 'Orchestrator', description: 'x' });
        const taskId = t.body.id || t.body.task?.id; assert.ok(taskId > 0, 'task created ' + JSON.stringify(t));
        await ev(`(() => { const R = window.fetch, at = new Date(Date.now() - 180000).toISOString(), json = b => Promise.resolve(new Response(JSON.stringify(b), { status: 200, headers: { 'Content-Type': 'application/json' } }));
            window.fetch = (url, opts = {}) => { const u = new URL(String(url), location.href);
                if (u.pathname === '/api/operator-asks') return json(u.searchParams.get('state') === 'answered'
                    ? { asks: u.searchParams.get('goal') === '${g.body.id}' ? [{ board: '${team}', kind: 'ask', id: 51, asker: 'Orchestrator', text: '@Operator ${LONG}', at, answered_at: at, answer_text: '@Orchestrator Yes, go ahead with that plan. Please keep the page tidy and easy to read.', goal_id: ${g.body.id}, task_id: ${taskId} }] : [], next_cursor: '' }
                    : []);
                return R(url, opts); }; return true; })()`);
        await ev(`(async () => { window.switchNavTab('hub-inbox'); const m = await import(${S} + 'inbox_tab.js'); await m.selectInboxTab('goals'); return true; })()`);
        await waitFor(`document.querySelector('${T} .ir-goal') !== null`, 'the goal row', 20000);
        await ev(`(() => { const h = document.querySelector('${T} .goal-decision-head'); if (h && h.getAttribute('aria-expanded') !== 'true') h.click(); return true; })()`);
        await waitFor(`[...document.querySelectorAll('${T} .gl-subject[data-subject-kind="question"]')].some(r => r.checkVisibility())`, 'the answered question row under the task', 20000);
        await ev(framesJs(4));
        assert.equal(await ev(`document.documentElement.dataset.rowSize || 'normal'`), 'normal', 'the walk saw the Normal row size');
        const bad = await ev(OVERLAPS(T));
        assert.deepEqual(bad, [], 'no title or context glyph reaches the owner, status or time cell beside it: ' + JSON.stringify(bad));
        console.log('PASS a long Goals row title ends before its owner at 1440');
    } finally { await removeBoards(ev, [team]).catch(() => {}); await client.close(); }
})().catch(e => { console.error('FAIL', e); process.exit(1); });
