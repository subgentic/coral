// Task #27064 (UI Accessibility's SHOULDs on task #27019): an open task left by another team tab does not put the Tasks place back
// on the now hidden Tasks list: the keyboard stays on the tab just picked (no fallback to the Tasks tab ~2 s later), and the new tab
// opens at its own place (the Tasks scrollTop is not written onto the shared scroller meanwhile). With the row still listed and with
// its task cancelled while open. Real board and tasks on the isolated server. 1280 and 390.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const { removeBoards } = require('./helpers/board_cleanup');
const { coralReady, framesJs } = require('./helpers/wait');
const BASE = require('./test_base').BASE;

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const B = 'hiddentab-' + Date.now().toString(36), problems = [];
    const post = (path, body) => ev(`fetch(${JSON.stringify('/api/board/' + B + path)}, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(${JSON.stringify(body)}) }).then(r => r.json())`);
    const load = async url => { await Page.navigate({ url: BASE + url }); await Page.loadEventFired(); await install(); await coralReady(ev, 'startup', 'liveList', 'liveListLoaded', 'settings'); };
    const check = (ok, what, info) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}${ok ? '' : ' ' + JSON.stringify(info)}`); if (!ok) problems.push(what); };
    const SC = sel => `(() => { let e = document.querySelector(${JSON.stringify(sel)}); while (e && !(e.scrollHeight > e.clientHeight + 1 && /auto|scroll/.test(getComputedStyle(e).overflowY))) e = e.parentElement; return e || document.scrollingElement; })()`;
    const ROWS = '#team-panel-tasks .ir-row[data-task-id]';
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        await load('/');
        await post('/subscribe', { subscriber_id: 'Dev', job_title: 'Dev' });
        const goals = [];
        for (let i = 0; i < 30; i++) { const g = await post('/goals', { title: 'Hidden tab goal ' + i, outcome: 'x', done_when: 'y', subscriber_id: 'Operator' }); goals.push(g.id); }
        for (let i = 0; i < 48; i++) await post('/tasks', { subscriber_id: 'Operator', title: 'Hidden tab task ' + String(i).padStart(2, '0'), goal_id: goals[i % 30], assigned_to: 'Dev', description: 'd' });
        for (const [w, h, mobile] of [[390, 844, true], [1280, 900, false]]) {
            await Emulation.setDeviceMetricsOverride({ width: w, height: h, deviceScaleFactor: 1, mobile }); await Emulation.setTouchEmulationEnabled({ enabled: mobile });
            for (const cancel of [false, true]) {
                const what = `${w} open task left by the Goals tab${cancel ? ', its task cancelled' : ''}`;
                await load(`/team/${B}/tasks`);
                await waitFor(`document.querySelectorAll(${JSON.stringify(ROWS)}).length >= 20`, what + ': the rows', 20000, `document.body.innerText.slice(0, 300)`);
                await waitFor(`(() => { const h = (${SC(ROWS)}).scrollHeight; if (h !== window.__h) { window.__h = h; window.__hAt = Date.now(); } return Date.now() - window.__hAt > 800; })()`, what + ': the rows settle', 15000);
                await ev(`(() => { const s = ${SC(ROWS)}; s.scrollTop = Math.round((s.scrollHeight - s.clientHeight) * 0.6); return true; })()`); await ev(framesJs(3));
                const at = await ev(`(() => { const s = ${SC(ROWS)}, mid = (s === document.scrollingElement ? 0 : s.getBoundingClientRect().top) + s.clientHeight / 2; const r = [...document.querySelectorAll(${JSON.stringify(ROWS)})].filter(x => x.getClientRects().length).find(x => x.getBoundingClientRect().bottom > mid); return { id: r.dataset.taskId, top: Math.round(s.scrollTop) }; })()`);
                await ev(`(r => (r.matches('.ir-name') ? r : r.querySelector('.ir-name')))(document.querySelector('${ROWS}[data-task-id="${at.id}"]'))?.click(); true`);
                await waitFor(`/\\/tasks\\/${at.id}$/.test(location.pathname)`, what + ': the task opened', 10000);
                if (cancel) await post(`/tasks/${at.id}/cancel`, { subscriber_id: 'Operator', message: 'not needed' });
                await ev(framesJs(3));
                await ev(`(b => { b.focus(); b.click(); return true; })(document.getElementById('team-tab-goals'))`); // the person picks the Goals tab
                await waitFor(`/\\/goals$/.test(location.pathname) && !!document.querySelector('#team-panel-goals')?.getClientRects().length`, what + ': on Goals', 10000, `location.pathname`);
                // the restore would run about two seconds: watch the Goals scroller and the keyboard through it
                // every 16 ms for about 2.4 s (the restore runs about two seconds): the page and the Goals scroller (the hidden Tasks list keeps its own scroller's place, for Back), and where the keyboard is
                const seen = await ev(`new Promise(res => { let n = 150, max = 0, gmax = 0, toTasks = ''; const s = document.scrollingElement, g = ${SC('#team-panel-goals')}; const f = () => { max = Math.max(max, Math.round(s.scrollTop)); gmax = Math.max(gmax, Math.round(g.scrollTop)); const a = document.activeElement; if (!toTasks && a && (a.id === 'team-tab-tasks' || a.closest?.('#team-panel-tasks'))) toTasks = a.id || a.className; if (--n > 0) setTimeout(f, 16); else res({ max, gmax, toTasks, focus: a?.id || a?.tagName || '' }); }; f(); })`);
                console.log(`MEASURE ${what}: Tasks scrollTop ${at.top}; page scrollTop max ${seen.max}, Goals scroller max ${seen.gmax}; keyboard pulled to Tasks ${JSON.stringify(seen.toTasks)}, at the end ${seen.focus}`);
                check(!seen.toTasks, `${what}: the keyboard is not pulled back to Tasks`, seen);
                if (!mobile) check(seen.focus === 'team-tab-goals', `${what}: the keyboard stays on the Goals tab`, seen); // on a phone a tapped tab does not keep the keyboard in any case
                check(seen.max < Math.max(20, at.top / 2) && seen.gmax < Math.max(20, at.top / 2), `${what}: Goals opens at its own place`, { tasksTop: at.top, seen });
            }
        }
        assert.deepEqual(problems, [], 'leaving an open task by another tab puts nothing back on the hidden Tasks list');
    } finally { await removeBoards(ev, [B]).catch(() => {}); await client.close(); }
    console.log('PASS another tab keeps the keyboard and its own place');
})().catch(e => { console.error(e); process.exit(1); });
