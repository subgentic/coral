// Task #26991 (the v2.1.48 phone scroll walk, MUST M2): scroll a list down, open a row, come back: the list is where it was, with the row that was opened in the same place on the screen and the
// keyboard on it, by the browser's Back (a phone's Back) and by the page's own arrow. The team's Tasks, the team's Goals and the Inbox's Goals (a task row under a goal). Before: Inbox Goals 970-1188 px
// went to 0 by both ways, team Goals 468 to 0 by both, team Tasks 963 to 0 by Back. Real board, goals and tasks on the isolated server. 1280 and 390.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const { removeBoards } = require('./helpers/board_cleanup');
const { coralReady, framesJs } = require('./helpers/wait');
const BASE = require('./test_base').BASE;

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const B = 'backplace-' + Date.now().toString(36), problems = [];
    const shot = require('./helpers/browser_shot')(Page);
    const post = (path, body) => ev(`fetch(${JSON.stringify('/api/board/' + B + path)}, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(${JSON.stringify(body)}) }).then(r => r.json())`);
    const load = async url => { await Page.navigate({ url: BASE + url }); await Page.loadEventFired(); await install(); await coralReady(ev, 'startup', 'liveList', 'liveListLoaded', 'settings'); };
    const check = (ok, what, info) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}${ok ? '' : ' ' + JSON.stringify(info)}`); if (!ok) problems.push(what); };
    /** The scroller of the first row that matches, and the row's place on it. */
    const SC = sel => `(() => { let e = document.querySelector(${JSON.stringify(sel)}); while (e && !(e.scrollHeight > e.clientHeight + 1 && /auto|scroll/.test(getComputedStyle(e).overflowY))) e = e.parentElement; return e || document.scrollingElement; })()`;
    const placeOf = (rows, key) => ev(`(() => { const s = ${SC(rows)}, r = [...document.querySelectorAll(${JSON.stringify(rows)})].find(x => x.getClientRects().length && ${key}(x)); const st = s === document.scrollingElement ? 0 : s.getBoundingClientRect().top;
        return { top: Math.round(s.scrollTop), y: r ? Math.round(r.getBoundingClientRect().top - st) : null, focus: !!r && r.contains(document.activeElement) && document.activeElement !== document.body, path: location.pathname }; })()`);
    const ARROW = `[...document.querySelectorAll('main button, main a, #main-content button, #main-content a, button, a')].find(b => b.getClientRects().length && /^\u2190/.test(b.textContent.trim()))`; // the page's own way back: "\u2190 Tasks", "\u2190 Goals"
    /** Scrolls the list down, opens the row in its middle, comes back by `how`, and says what moved. */
    async function round(at, name, url, rows, open, how, prep = async () => {}) {
        const what = `${at} ${name}, ${how}`;
        await load(url); await prep(what);
        await waitFor(`document.querySelectorAll(${JSON.stringify(rows)}).length >= 20`, what + ': the rows', 20000, `document.body.innerText.slice(0, 300)`);
        await waitFor(`(() => { const h = (${SC(rows)}).scrollHeight; if (h !== window.__h) { window.__h = h; window.__hAt = Date.now(); } return Date.now() - window.__hAt > 800; })()`, what + ': the rows settle', 15000);
        await ev(`(() => { const s = ${SC(rows)}; s.scrollTop = Math.round((s.scrollHeight - s.clientHeight) * 0.6); return true; })()`); await ev(framesJs(3));
        const key = await ev(`(() => { const s = ${SC(rows)}, mid = (s === document.scrollingElement ? 0 : s.getBoundingClientRect().top) + s.clientHeight / 2; const r = [...document.querySelectorAll(${JSON.stringify(rows)})].filter(x => x.getClientRects().length).find(x => x.getBoundingClientRect().bottom > mid); return r.dataset.taskId || r.dataset.goalId || r.dataset.rowKey; })()`);
        const KEY = `(x => (x.dataset.taskId || x.dataset.goalId || x.dataset.rowKey) === ${JSON.stringify(key)})`;
        const before = await placeOf(rows, KEY);
        if (before.top < 200) problems.push(`${what}: the list did not scroll (${before.top})`);
        await open(`[...document.querySelectorAll(${JSON.stringify(rows)})].find(x => x.getClientRects().length && ${KEY}(x))`);
        await waitFor(`location.pathname !== ${JSON.stringify(before.path)}`, what + ': the row opened', 10000);
        await waitFor(`!document.querySelector(${JSON.stringify(rows)})?.getClientRects().length || location.pathname.includes('/inbox/')`, what + ': the list is covered', 10000).catch(() => {});
        await ev(framesJs(3));
        if (how === 'Back') await ev(`history.back(); true`);
        else { await waitFor(`!!${ARROW}`, what + ': the arrow', 10000, `document.body.innerText.slice(0, 300)`); await ev(`${ARROW}.click(); true`); }
        await waitFor(`location.pathname === ${JSON.stringify(before.path)}`, what + ': back on the list', 10000);
        await waitFor(`[...document.querySelectorAll(${JSON.stringify(rows)})].some(x => x.getClientRects().length)`, what + ': the rows again', 10000).catch(() => {});
        await ev(framesJs(60)); // a list drawn again as its data arrives settles: what is judged is where it rests
        const after = await placeOf(rows, KEY);
        console.log(`MEASURE ${what}: scrollTop ${before.top} -> ${after.top}, the row at ${before.y} -> ${after.y} px, focus ${after.focus}`);
        check(after.y !== null && Math.abs(after.y - before.y) <= 2, `${what}: the opened row is where it was`, { before, after });
        check(after.focus, `${what}: the keyboard is on the row`, { before, after });
        await shot(`back-place-${name.replace(/\W+/g, '-')}-${how === 'Back' ? 'back' : 'arrow'}-${at}`);
    }
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        await load('/');
        await post('/subscribe', { subscriber_id: 'Dev', job_title: 'Dev' });
        const goals = [];
        for (let i = 0; i < 24; i++) { const g = await post('/goals', { title: 'Back place goal ' + String(i).padStart(2, '0'), outcome: 'x', done_when: 'y', subscriber_id: 'Operator' }); goals.push(g.id); }
        for (let i = 0; i < 48; i++) await post('/tasks', { subscriber_id: 'Operator', title: 'Back place task ' + String(i).padStart(2, '0'), goal_id: goals[i % 12], assigned_to: 'Dev', description: 'd' });
        const clickOpen = async row => { // a click opens the row, or previews it with Open task page (the Goals' task list)
            await ev(`(r => (r.matches('.ir-name') ? r : r.querySelector('.ir-name, .goal-decision-toggle, .goal-card-title, button')))(${row})?.click(); true`);
            await waitFor(`location.pathname.match(/\\/(tasks|goals)\\/(.+\\/)?\\d+$/) || !![...document.querySelectorAll('button')].find(b => b.getClientRects().length && b.textContent.trim() === 'Open task page')`, 'the row opens', 10000, `({ path: location.pathname, buttons: [...document.querySelectorAll('button, a')].filter(b => b.getClientRects().length).map(b => b.textContent.trim().slice(0, 30)).filter(Boolean).slice(-25), dialog: document.querySelector('dialog[open], .sheet:not([hidden]), [role=dialog]:not([hidden])')?.className })`);
            const more = await ev(`(b => { if (b && !/\\/(tasks|goals)\\/(.+\\/)?\\d+$/.test(location.pathname)) { b.click(); return true; } return false; })([...document.querySelectorAll('button')].find(b => b.getClientRects().length && b.textContent.trim() === 'Open task page'))`);
            if (more) await ev(framesJs(2));
        };
        const FOLD = `[...document.querySelectorAll('#group-table-view button')].find(b => b.getClientRects().length && /^unfold_(less|more)/.test(b.textContent.trim()))`;
        const unfold = async what => { // every goal open, so its tasks are rows of the list
            await waitFor(`!!${FOLD}`, what + ': Expand all', 15000, `document.body.innerText.slice(0, 300)`);
            if (await ev(`${FOLD}.textContent.trim().startsWith('unfold_less')`)) { await ev(`${FOLD}.click(); true`); await waitFor(`${FOLD}.textContent.trim().startsWith('unfold_more')`, what + ': all folded', 5000); }
            await ev(`${FOLD}.click(); true`);
        };
        for (const [w, h, mobile] of [[390, 844, true], [1280, 900, false]]) {
            await Emulation.setDeviceMetricsOverride({ width: w, height: h, deviceScaleFactor: 1, mobile }); await Emulation.setTouchEmulationEnabled({ enabled: mobile });
            for (const how of ['Back', 'the arrow']) {
                await round(w, 'team Tasks', `/team/${B}/tasks`, '#team-panel-tasks .ir-row[data-task-id]', clickOpen, how);
                await round(w, 'team Goals', `/team/${B}/goals`, '#team-panel-goals .goal-decision-head[data-goal-id], #team-panel-goals .goal-card[data-goal-id]', clickOpen, how);
                await round(w, 'Inbox Goals', `/inbox/goals`, '#group-table-view .ir-name[data-task-id]', clickOpen, how, unfold);
            }
        }
        assert.deepEqual(problems, [], 'Back keeps the list place');
    } finally { await removeBoards(ev, [B]).catch(() => {}); await client.close(); }
    console.log('PASS Back and the arrow bring the reader to the row they opened, in place, with the keyboard on it');
})().catch(e => { console.error(e); process.exit(1); });
