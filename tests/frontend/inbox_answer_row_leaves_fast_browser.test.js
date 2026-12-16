// Answering a question takes its Needs you row off the page within 300 ms of the server's answer (since task #27128 the choice is in the question the row's Answer opens: Monday is pressed there) (on a loaded machine: less the time the page was stalled, see below) at 1280 (a real mouse over it) and 390 (a real touch) (task #24484, Beta #24457: the row stayed ~2.15 s at 1280
// while the toast was on time). Real server and a stood-in agent; retries 0.
const assert = require('node:assert/strict');
const { launchStandIn } = require('./helpers/stand_in_agent');
const BASE = require('./test_base').BASE;
const { quietLaunchNotice, restoreLaunchNotice } = require('./helpers/launch_notice');
const { connect } = require('./agent_view_harness');
const { coralReady } = require('./helpers/wait');
const { removeBoards } = require('./helpers/board_cleanup');

async function httpJson(method, path, body, headers = {}) {
    const r = await fetch(BASE + path, { method, headers: { 'Content-Type': 'application/json', ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });
    let data = null; try { data = await r.json(); } catch { /* no body */ }
    return { status: r.status, data };
}

(async () => {
    const B = 'ar-' + Date.now().toString(36);
    let standIn = null, client = null, evp = null;
    try {
        const c = await connect(); client = c.client; const { Page, Emulation, ev, waitFor, PRELOAD, install } = c; evp = ev;
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        const S = `(window.__coralStatic || '/static/')`;
        const person = (method, path, body) => ev(`fetch(${JSON.stringify(path)}, { method: ${JSON.stringify(method)}, headers: { 'Content-Type': 'application/json' }, body: ${body === undefined ? 'undefined' : JSON.stringify(JSON.stringify(body))} }).then(async r => ({ status: r.status, data: await r.json().catch(() => null) }))`);
        await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await quietLaunchNotice(Page, ev, BASE + '/'); await install(); await coralReady(ev, 'startup', 'liveList', 'liveListLoaded', 'settings');
        standIn = await launchStandIn(httpJson, { displayName: 'Day Picker' });
        if (!standIn.sid) throw new Error('no stand-in agent: ' + standIn.diag);
        const tok = { 'X-Coral-Session-Token': standIn.token };
        const liveList = await (await fetch(BASE + '/api/sessions/live')).json().catch(() => []);
        const live = (Array.isArray(liveList) ? liveList : liveList.sessions || []).find(x => x.session_id === standIn.sid) || {};
        assert.ok(live.agent_type, 'the stand-in is in the live list');
        assert.ok((await httpJson('POST', `/api/board/${B}/subscribe`, { subscriber_id: 'Day Picker', job_title: 'Writer', session_name: `${live.agent_type}-${standIn.sid}` })).status < 300);
        assert.ok((await person('POST', `/api/board/${B}/subscribe`, { subscriber_id: 'Operator', job_title: 'Operator' })).status < 300);
        const ask = async (text, buttons) => { const r = await httpJson('POST', `/api/board/${B}/messages`, { subscriber_id: 'Day Picker', content: text, ask: true, buttons }, tok); assert.equal(r.status, 200, JSON.stringify(r)); return r.data.id; };
        const mine = async () => (await person('GET', '/api/operator-asks')).data.filter(a => a.board === B);

        for (const width of [1280, 390]) {
            const q = `Which day should the release go out ${width}?`;
            await ask(`@Operator ${q}`, ['Monday=reply', 'Friday=reply']);
            await Emulation.setDeviceMetricsOverride({ width, height: 900, deviceScaleFactor: 1, mobile: width < 768 });
            await Emulation.setTouchEmulationEnabled({ enabled: width < 768 });
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await quietLaunchNotice(Page, ev, BASE + '/'); await install(); await coralReady(ev, 'startup', 'liveList', 'liveListLoaded', 'settings');
            await ev(`window.switchNavTab('hub-inbox'); import(${S} + 'operator_asks.js').then(m => m.refreshOperatorAsks(true)).then(() => import(${S} + 'inbox_tab.js')).then(m => m.selectInboxTab('needs')).then(() => true)`);
            const row = `[...document.querySelectorAll('#group-table-view .nl-row')].find(r => r.textContent.includes(${JSON.stringify(q)}))`;
            await waitFor(`!!(${row})`, width + ': the question has a row', 15000);
            // the row's Answer opens the question; its choices are there, not on the row (task #27128)
            const D = `document.querySelector('dialog.inbox-ask-dialog[open]')`, offer = `[...(${D}?.querySelectorAll('.inbox-ask-offers-list button') || [])].find(b => b.textContent.trim() === 'Monday')`;
            await ev(`(${row}).querySelector('button[aria-label^="Answer the question of"]').click(); true`);
            await waitFor(`!!(${offer})`, width + ': the question opens with Monday', 8000);
            const spot = await ev(`(() => { const b = ${offer}; b.scrollIntoView({ block: 'center', behavior: 'instant' }); const r = b.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
            // time the row's leaving inside the page, from the click event itself, so the harness adds nothing
            await ev(`(() => { window.__gone = null; window.__resp = null; window.__t0 = null; window.__respSeen = new Promise(r => { window.__respDone = r; }); const of = window.fetch; window.fetch = function (u, o) { const p = of.apply(this, arguments); if (o && o.method && o.method !== 'GET' && window.__t0 !== null && window.__resp === null) p.then(() => { if (window.__resp === null) { window.__resp = performance.now() - window.__t0; window.__respDone(); } }, () => window.__respDone()); return p; }; const find = () => ${row.replace(/\n/g, ' ')}; const r0 = find(); document.addEventListener('click', e => { if (e.target.closest && e.target.closest('.inbox-ask-offers-list button')) { const t0 = performance.now(); window.__t0 = t0; window.__stall = 0; let last = t0; const tick = () => { const n = performance.now(); if (n - last > 50) window.__stall += n - last - 4; last = n; if (!r0.isConnected || r0.hidden || !find()) window.__gone = performance.now() - t0; else setTimeout(tick, 4); }; setTimeout(tick, 0); } }, { capture: true, once: true }); return true; })()`);
            if (width === 390) { await client.Input.dispatchTouchEvent({ type: 'touchStart', touchPoints: [spot] }); await client.Input.dispatchTouchEvent({ type: 'touchEnd', touchPoints: [] }); }
            else { await client.Input.dispatchMouseEvent({ type: 'mouseMoved', x: spot.x, y: spot.y }); await client.Input.dispatchMouseEvent({ type: 'mousePressed', x: spot.x, y: spot.y, button: 'left', clickCount: 1 }); await client.Input.dispatchMouseEvent({ type: 'mouseReleased', x: spot.x, y: spot.y, button: 'left', clickCount: 1 }); }
            await waitFor(`window.__gone !== null`, width + ': the row goes', 8000);
            const gone = await ev(`window.__gone`);
            // Load-proof (task #26254). The row's leave is what the page does AFTER the server's answer is back (the part this guards: the row stayed ~2.15 s, a timer), less the time this page's main thread was
            // stalled by a loaded machine (a 4 ms tick that came more than 50 ms late: 994-1242 ms was seen on a loaded runner). A quiet machine stalls nothing, so its limit stays 300 ms; a row that waits on a timer shows no stall and fails.
            await ev(`window.__respSeen.then(() => true)`); // the row goes as the answer is sent (task #26937), so it can be gone before the server's answer is back
            const resp = await ev(`window.__resp`), stall = await ev(`window.__stall`);
            assert.ok(resp != null, width + ': the answer\'s request was seen');
            const own = gone - resp - stall;
            assert.ok(own < 300, width + ': the row was on the page ' + Math.round(own) + ' ms after the server answered (limit 300; ' + Math.round(gone) + ' ms after the click, answer at ' + Math.round(resp) + ' ms, ' + Math.round(stall) + ' ms of it the page stalled by load)');
            console.log('PASS row left in ' + Math.round(own) + ' ms (own) at ' + width + ' (' + Math.round(gone) + ' ms after the click, ' + Math.round(stall) + ' ms stalled)');
        }
        console.log('PASS inbox_answer_row_leaves_fast');
    } finally { try { await restoreLaunchNotice(evp); } catch (e) {} if (standIn) await standIn.stop().catch(() => {}); if (evp) await removeBoards(evp, [B]).catch(() => {}); if (client) await client.close().catch(() => {}); }
})().catch(e => { console.error(e); process.exit(1); });
