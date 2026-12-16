// Task #27019 (UI Accessibility's SHOULDs on task #26991): Back keeps the list place, and
// 1. a row that is gone when the reader comes back (its task cancelled while open) leaves the keyboard on the list's old fallback (the row, else the Tasks tab), not on the page;
// 2. an Inbox folder left by another tab is a fresh open later: no old row takes the place or the keyboard;
// 3. any input on the page stops the restore, not only input inside the list.
// Real board and tasks on the isolated server. 1280 and 390.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const { removeBoards } = require('./helpers/board_cleanup');
const { coralReady, framesJs } = require('./helpers/wait');
const BASE = require('./test_base').BASE;

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const B = 'lostrow-' + Date.now().toString(36), problems = [];
    const post = (path, body) => ev(`fetch(${JSON.stringify('/api/board/' + B + path)}, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(${JSON.stringify(body)}) }).then(r => r.json())`);
    const load = async url => { await Page.navigate({ url: BASE + url }); await Page.loadEventFired(); await install(); await coralReady(ev, 'startup', 'liveList', 'liveListLoaded', 'settings'); };
    const check = (ok, what, info) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}${ok ? '' : ' ' + JSON.stringify(info)}`); if (!ok) problems.push(what); };
    const SC = sel => `(() => { let e = document.querySelector(${JSON.stringify(sel)}); while (e && !(e.scrollHeight > e.clientHeight + 1 && /auto|scroll/.test(getComputedStyle(e).overflowY))) e = e.parentElement; return e || document.scrollingElement; })()`;
    const ARROW = `[...document.querySelectorAll('button, a')].find(b => b.getClientRects().length && /^←/.test(b.textContent.trim()))`;
    const FOCUS = `(a => ({ body: !a || a === document.body, id: a?.id || '', cls: String(a?.className || '').slice(0, 60), text: (a?.textContent || '').trim().slice(0, 40) }))(document.activeElement)`;
    /** Scrolls the list to 60 % and gives the row in the middle of its scroller. */
    const middle = async rows => {
        await waitFor(`document.querySelectorAll(${JSON.stringify(rows)}).length >= 20`, 'the rows', 20000, `document.body.innerText.slice(0, 300)`);
        await waitFor(`(() => { const h = (${SC(rows)}).scrollHeight; if (h !== window.__h) { window.__h = h; window.__hAt = Date.now(); } return Date.now() - window.__hAt > 800; })()`, 'the rows settle', 15000);
        await ev(`(() => { const s = ${SC(rows)}; s.scrollTop = Math.round((s.scrollHeight - s.clientHeight) * 0.6); return true; })()`); await ev(framesJs(3));
        return ev(`(() => { const s = ${SC(rows)}, mid = (s === document.scrollingElement ? 0 : s.getBoundingClientRect().top) + s.clientHeight / 2; const r = [...document.querySelectorAll(${JSON.stringify(rows)})].filter(x => x.getClientRects().length).find(x => x.getBoundingClientRect().bottom > mid); return { id: r.dataset.taskId, top: Math.round(s.scrollTop) }; })()`);
    };
    const openName = sel => ev(`(r => (r.matches('.ir-name') ? r : r.querySelector('.ir-name')))(document.querySelector(${JSON.stringify(sel)}))?.click(); true`);
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        await load('/');
        await post('/subscribe', { subscriber_id: 'Dev', job_title: 'Dev' });
        const goals = [];
        for (let i = 0; i < 12; i++) { const g = await post('/goals', { title: 'Lost row goal ' + String(i).padStart(2, '0'), outcome: 'x', done_when: 'y', subscriber_id: 'Operator' }); goals.push(g.id); }
        for (let i = 0; i < 48; i++) await post('/tasks', { subscriber_id: 'Operator', title: 'Lost row task ' + String(i).padStart(2, '0'), goal_id: goals[i % 12], assigned_to: 'Dev', description: 'd' });
        const FOLD = `[...document.querySelectorAll('#group-table-view button')].find(b => b.getClientRects().length && /^unfold_(less|more)/.test(b.textContent.trim()))`;
        const unfold = async () => {
            await waitFor(`!!${FOLD}`, 'Expand all', 15000, `document.body.innerText.slice(0, 300)`);
            if (await ev(`${FOLD}.textContent.trim().startsWith('unfold_less')`)) { await ev(`${FOLD}.click(); true`); await waitFor(`${FOLD}.textContent.trim().startsWith('unfold_more')`, 'all folded', 5000); }
            await ev(`${FOLD}.click(); true`);
        };
        for (const [w, h, mobile] of [[390, 844, true], [1280, 900, false]]) {
            await Emulation.setDeviceMetricsOverride({ width: w, height: h, deviceScaleFactor: 1, mobile }); await Emulation.setTouchEmulationEnabled({ enabled: mobile });

            // 1. the opened task is cancelled while it is open: back on the list, the keyboard is on the list's fallback, not on the page
            for (const how of ['Back']) { // the arrow does not read the list again, so the cancelled row is still there and takes the keyboard
                const what = `${w} team Tasks, a row gone, ${how}`, ROWS = '#team-panel-tasks .ir-row[data-task-id]';
                await load(`/team/${B}/tasks`);
                const at = await middle(ROWS);
                await openName(`${ROWS}[data-task-id="${at.id}"]`);
                await waitFor(`/\\/tasks\\/${at.id}$/.test(location.pathname)`, what + ': the task opened', 10000);
                const r = await post(`/tasks/${at.id}/cancel`, { subscriber_id: 'Operator', message: 'not needed' });
                await ev(framesJs(3));
                if (how === 'Back') await ev(`history.back(); true`);
                else { await waitFor(`!!${ARROW}`, what + ': the arrow', 10000); await ev(`${ARROW}.click(); true`); }
                await waitFor(`/\\/tasks$/.test(location.pathname)`, what + ': back on the list', 10000);
                await waitFor(`!document.querySelector('${ROWS}[data-task-id="${at.id}"]')?.getClientRects().length`, what + ': the cancelled row has left the list', 10000, `({ cancel: ${JSON.stringify(r)} })`);
                await ev(framesJs(150)); // the restore gives up after about two seconds
                const f = await ev(FOCUS);
                console.log(`MEASURE ${what}: focus ${JSON.stringify(f)}`);
                check(!f.body, `${what}: the keyboard is not left on the page`, f);
            }

            // 2. an Inbox folder left by another tab: opened again later, it is a fresh open
            {
                const what = `${w} Inbox Goals, left by another tab`, ROWS = '#group-table-view .ir-name[data-task-id]';
                await load('/inbox/goals'); await unfold();
                const at = await middle(ROWS);
                await openName(`${ROWS}[data-task-id="${at.id}"]`);
                await waitFor(`/\\/tasks\\/.*${at.id}$/.test(location.pathname)`, what + ': the task opened', 10000);
                await ev(`window.switchNavTab('agents'); true`);
                await waitFor(`document.body.getAttribute('data-nav-tab') === 'agents'`, what + ': on Agents', 10000);
                await ev(framesJs(5));
                await ev(`document.getElementById('nav-tab-hub-inbox').click(); true`);
                await waitFor(`document.body.getAttribute('data-nav-tab') === 'hub-inbox'`, what + ': the Inbox again', 10000);
                await ev(`(a => { a.href = '/inbox/goals'; document.getElementById('main-content')?.append(a) || document.body.append(a); a.click(); a.remove(); return true; })(document.createElement('a'))`); // a link to the folder, as the folders list is on a phone (a select) and on a desktop
                await waitFor(`location.pathname === '/inbox/goals'`, what + ': the Goals folder', 10000, `location.pathname`);
                await ev(framesJs(60));
                const now = await ev(`(() => { const s = ${SC(ROWS)}, a = document.activeElement; return { top: Math.round(s.scrollTop), onOld: !!a && a !== document.body && !!a.closest?.('[data-task-id="${at.id}"]') }; })()`);
                console.log(`MEASURE ${what}: scrollTop ${at.top} -> ${now.top}, keyboard on the old row ${now.onOld}`);
                check(now.top < at.top / 2 && !now.onOld, `${what}: no old place or row is put back`, { before: at.top, now });
            }

            // 3. a key pressed outside the list stops the restore: the reader's own scroll after it is not undone
            {
                const what = `${w} team Tasks, input outside the list`, ROWS = '#team-panel-tasks .ir-row[data-task-id]';
                await load(`/team/${B}/tasks`);
                const at = await middle(ROWS);
                await openName(`${ROWS}[data-task-id="${at.id}"]`);
                await waitFor(`/\\/tasks\\/${at.id}$/.test(location.pathname)`, what + ': the task opened', 10000);
                await ev(framesJs(3));
                await ev(`history.back(); true`);
                await waitFor(`/\\/tasks$/.test(location.pathname)`, what + ': back on the list', 10000);
                await ev(framesJs(2));
                await ev(`(() => { const t = document.querySelector('#nav-tab-agents') || document.body; t.dispatchEvent(new KeyboardEvent('keydown', { key: 'Shift', bubbles: true })); /* a key outside the list (the row has the keyboard, so a real key would land inside it) */ const s = ${SC(ROWS)}; s.scrollTop = 0; return true; })()`);
                await ev(framesJs(30));
                const top = await ev(`Math.round((${SC(ROWS)}).scrollTop)`);
                console.log(`MEASURE ${what}: scrollTop ${at.top} -> 0 by the reader -> ${top}`);
                check(top < 50, `${what}: the restore stopped`, { before: at.top, top });
            }
        }
        assert.deepEqual(problems, [], 'Back keeps the list place without taking a lost row or a stale folder');
    } finally { await removeBoards(ev, [B]).catch(() => {}); await client.close(); }
    console.log('PASS a lost row leaves the keyboard on the list, a folder left by another tab opens fresh, any input stops the restore');
})().catch(e => { console.error(e); process.exit(1); });
