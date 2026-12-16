// Team Goals tab (task #27062, UI Accessibility's two SHOULDs on task #26990), on a real board on the isolated server, at 1280 and at 390 with touch:
// 1. a goal opened from the middle of a scrolled list opens at its top, its back link on screen (at 390 it opened mid-way, back link top -123: the list's place was held onto the goal page);
// 2. (390) a touch scroll cancels the pointer while the finger is still down: a goal that arrives then is not drawn under the finger until it lifts, and then shows;
// 3. goals that update during the press that opens a goal (or, on Back, closes it) are not painted back over the page that press opened, and focus stays.
const { connect } = require('./agent_view_harness');
const { removeBoards } = require('./helpers/board_cleanup');
const BASE = require('./test_base').BASE;
const { coralReady, framesJs } = require('./helpers/wait');

const N = 14, T0 = Date.now(), log = m => console.log(`[${((Date.now() - T0) / 1000).toFixed(1)}s] ${m}`);

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const { Input } = client, B = 'gtop-' + Date.now().toString(36), failures = [], check = require('./helpers/browser_check')(failures);
    const api = (method, path, body) => ev(`fetch(${JSON.stringify(path)}, { method: ${JSON.stringify(method)}, headers: { 'Content-Type': 'application/json' }, body: ${JSON.stringify(JSON.stringify(body))} }).then(async r => ({ status: r.status, body: await r.json().catch(() => ({})) }))`);
    const load = async url => { await Page.navigate({ url: BASE + url }); await Page.loadEventFired(); await install(); await coralReady(ev, 'startup', 'liveList', 'liveListLoaded', 'settings'); };
    let seq = 0;
    const addGoal = () => api('POST', `/api/board/${B}/goals`, { subscriber_id: 'Operator', title: `Goal ${++seq} of the team`, outcome: 'o', done_when: 'd' });
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        await load('/');
        await api('POST', `/api/board/${B}/subscribe`, { subscriber_id: 'orch', job_title: 'Orchestrator', session_name: 'o-' + B });
        const ids = [];
        for (let i = 0; i < N; i++) { const r = await addGoal(); if (r.status >= 300) throw new Error('goal: ' + JSON.stringify(r)); ids.push(r.body.id ?? r.body.goal?.id); }
        // every goal has tasks, so an opened goal's page is taller than the screen (a short one cannot hold a place: the browser puts it at the top)
        for (const id of ids) for (let t = 0; t < 10; t++) { const r = await api('POST', `/api/board/${B}/tasks`, { created_by: 'orch', title: `Task ${t} of goal ${id}`, body: 'x', priority: 'medium', goal_id: id }); if (r.status >= 300) throw new Error('task: ' + JSON.stringify(r)); }
        const P = `document.getElementById('team-panel-goals')`;
        const ROWS = `[...(${P}?.querySelectorAll('tr.dt-row[data-key], .ir-row[data-row-key]') || [])].filter(r => r.getClientRects().length)`;
        const frames = async n => { for (let i = 0; i < n; i++) await ev(framesJs(6)); };
        // the list scrolled so its middle row is mid-screen; returns that row's place and a point on its name
        const toMiddle = () => ev(`(() => { const rows = ${ROWS}; let s = rows[0].parentElement; while (s && s !== document.body && !(s.scrollHeight > s.clientHeight + 4 && /auto|scroll/.test(getComputedStyle(s).overflowY))) s = s.parentElement; if (!s || s === document.body) s = document.scrollingElement;
            const r = rows[Math.floor(rows.length / 2)], box = s === document.scrollingElement ? { top: 0, height: innerHeight } : s.getBoundingClientRect();
            s.scrollTop += r.getBoundingClientRect().top - (box.top + box.height / 2); const n = r.querySelector('.ir-name') || r, b = n.getBoundingClientRect();
            return { scrolled: Math.round(s.scrollTop), key: r.dataset.key ?? r.dataset.rowKey, top: r.getBoundingClientRect().top, x: Math.round(b.left + Math.min(20, b.width / 2)), y: Math.round(b.top + b.height / 2) }; })()`);
        for (const [w, h, mobile] of [[1280, 800, false], [390, 844, true]]) {
            await Emulation.setDeviceMetricsOverride({ width: w, height: h, deviceScaleFactor: 1, mobile });
            await Emulation.setTouchEmulationEnabled(mobile ? { enabled: true, maxTouchPoints: 5 } : { enabled: false });
            await load(`/team/${B}/goals`);
            if (!(await waitFor(`${ROWS}.length >= ${N}`, `${w}: the goals`, 10000).then(() => true, () => false))) { check(false, `${w}: ${N} goals show (${await ev(`${ROWS}.length`)})`); continue; }
            await ev(framesJs(5));
            // 1. a goal opened from the middle of the list opens at its top
            const at = await toMiddle(); await ev(framesJs(5));
            check(at.scrolled > 50, `${w}: the list scrolls (${at.scrolled})`);
            if (mobile) { await Input.dispatchTouchEvent({ type: 'touchStart', touchPoints: [{ x: at.x, y: at.y }] }); await Input.dispatchTouchEvent({ type: 'touchEnd', touchPoints: [] }); }
            else { await Input.dispatchMouseEvent({ type: 'mousePressed', x: at.x, y: at.y, button: 'left', clickCount: 1 }); await Input.dispatchMouseEvent({ type: 'mouseReleased', x: at.x, y: at.y, button: 'left', clickCount: 1 }); }
            const opened = await waitFor(`${P}?.classList.contains('goals-open') || !!document.querySelector('#team-panel-goals .goals-open, .goals-open #goals-detail-title')`, `${w}: the goal opens`, 8000).then(() => true, () => false);
            check(opened, `${w}: tapping a goal's name opens it`);
            await frames(20); // the goal's tasks and files mount after it opens: the place must not be dragged down as they do
            const back = await ev(`(() => { const b = [...document.querySelectorAll('#team-panel-goals .goals-back, #team-panel-goals #goals-detail-title')].find(x => x.getClientRects().length); return b ? Math.round(b.getBoundingClientRect().top) : null; })()`);
            check(back != null && back >= 0 && back < h / 2, `${w}: the opened goal shows its top, back link on screen (its top at ${back})`);
            // 3. goals update while a finger or the mouse is down: the draw waits for the lift, and the click of that same press opens (or closes) a goal. The waiting
            // draw is the old page's: it must not be put back over the goal just opened (QA Reviewer 2's MUST on task #27062), nor over the list just closed to.
            const press = (x, y) => mobile ? Input.dispatchTouchEvent({ type: 'touchStart', touchPoints: [{ x, y }] }) : Input.dispatchMouseEvent({ type: 'mousePressed', x, y, button: 'left', clickCount: 1 });
            const lift = (x, y) => mobile ? Input.dispatchTouchEvent({ type: 'touchEnd', touchPoints: [] }) : Input.dispatchMouseEvent({ type: 'mouseReleased', x, y, button: 'left', clickCount: 1 });
            // the update is read while the press is still down, and short: a touch held past Chrome's long-press time (about 500 ms) sends no click, so the finger lifts once the goals are read (counted at the page's fetch), not after a fixed wait
            const updated = async () => { const t = Date.now(); await ev(`window.__goalReads = 0; true`); const r = await addGoal(); if (r.status >= 300) throw new Error('goal: ' + JSON.stringify(r)); await ev(`document.dispatchEvent(new Event('coral:goals-changed'))`);
                await waitFor(`window.__goalReads > 0`, `${w}: the update is read during the press`, 3000); await ev(framesJs(2)); log(`${w}: pressed ${Date.now() - t} ms`); };
            const countReads = () => ev(`(() => { const f = window.fetch; window.fetch = (...a) => f(...a).then(r => { if (/\\/goals/.test(String(a[0]?.url ?? a[0]))) window.__goalReads = (window.__goalReads || 0) + 1; return r; }); return true; })()`);
            const OPEN = `(${P}?.classList.contains('goals-open') || !!document.querySelector('#team-panel-goals .goals-open'))`;
            const BACK = `[...document.querySelectorAll('#team-panel-goals .goals-back')].find(x => x.getClientRects().length)`;
            await load(`/team/${B}/goals`); await countReads();
            await waitFor(`${ROWS}.length >= ${N}`, `${w}: the goals for the press`, 10000); await ev(framesJs(5));
            const row = await toMiddle(); await ev(framesJs(5));
            await press(row.x, row.y); await updated(); await lift(row.x, row.y);
            await waitFor(OPEN, `${w}: the pressed goal opens`, 8000).catch(() => {});
            await frames(20);
            const after = await ev(`({ open: ${OPEN}, back: !!${BACK}, focus: document.activeElement === document.body ? 'body' : document.activeElement?.isConnected ? 'ok' : 'gone' })`);
            check(after.open && after.back, `${w}: goals that updated during the press that opened a goal do not paint the list back over it (${JSON.stringify(after)})`);
            check(after.focus === 'ok', `${w}: focus stays on the page after an update during the press that opened a goal (${after.focus})`);
            // the mirror: an update during the press on the goal's back link, then the list
            const b = await ev(`(() => { const b = ${BACK}; if (!b) return null; const r = b.getBoundingClientRect(); return { x: Math.round(r.left + Math.min(12, r.width / 2)), y: Math.round(r.top + r.height / 2) }; })()`);
            if (!b) check(false, `${w}: the opened goal has a back link to press`);
            else {
                await press(b.x, b.y); await updated(); await lift(b.x, b.y);
                await waitFor(`!${OPEN}`, `${w}: back closes the goal`, 8000).catch(() => {});
                await frames(20);
                const list = await ev(`({ open: ${OPEN}, rows: ${ROWS}.length })`);
                check(!list.open && list.rows >= N, `${w}: goals that updated during the press on Back do not paint the goal back over the list (${JSON.stringify(list)})`);
            }
            if (!mobile) continue;
            // 2. a finger on the list that starts a scroll: the browser cancels the pointer, the finger is still down
            await load(`/team/${B}/goals`);
            await waitFor(`${ROWS}.length >= ${N}`, `${w}: the goals again`, 10000);
            await ev(framesJs(5));
            const held = await toMiddle(); await ev(framesJs(5));
            const n = await ev(`${ROWS}.length`);
            await Input.dispatchTouchEvent({ type: 'touchStart', touchPoints: [{ x: held.x, y: held.y }] });
            await ev(`document.dispatchEvent(new PointerEvent('pointercancel', { pointerType: 'touch', bubbles: true }))`); // what the browser sends when the touch turns into a scroll
            const r = await addGoal(); if (r.status >= 300) throw new Error('goal: ' + JSON.stringify(r));
            await ev(`document.dispatchEvent(new Event('coral:goals-changed'))`); log(`${w}: held (pointer cancelled), added`);
            await frames(10);
            check(await ev(`${ROWS}.length`) === n, `${w}: while the finger is still down after the scroll cancels the pointer, the new goal is not drawn under it (${await ev(`${ROWS}.length`)} rows, was ${n})`);
            await Input.dispatchTouchEvent({ type: 'touchEnd', touchPoints: [] });
            check(await waitFor(`${ROWS}.length > ${n}`, `${w}: the new goal after the lift`, 10000).then(() => true, () => false), `${w}: the new goal shows once the finger lifts`);
        }
    } finally {
        await removeBoards(ev, [B]).catch(() => {}); await client.close();
    }
    if (failures.length) { console.error(failures.join('\n')); process.exit(1); }
    console.log('team_goal_open_top: ok');
})().catch(e => { console.error(e); process.exit(1); });
