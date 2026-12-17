// Task #27249: on a phone the first task in view and every task below it are cancelled at once while more than a screen of tasks arrives above. No row from the one read on is left to hold,
// so the nearest row above it is, as far as the list's end allows.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const { removeBoards } = require('./helpers/board_cleanup');
const { coralReady, framesJs } = require('./helpers/wait');
const BASE = require('./test_base').BASE;

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const B = `bulk-${Date.now().toString(36)}`;
    const post = (path, body) => ev(`fetch(${JSON.stringify(path)}, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: ${JSON.stringify(JSON.stringify(body))} }).then(async r => { if (!r.ok) throw new Error(${JSON.stringify(path)} + ': ' + r.status + ' ' + await r.text()); return r.json(); })`);
    const ROWS = `[...document.querySelectorAll('#team-panel-tasks .ir-row[data-row-key]')].filter(r => r.getClientRects().length)`;
    const NAMES = `${ROWS}.map(r => r.textContent.match(/Task \\w+/)[0])`;
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        await Emulation.setDeviceMetricsOverride({ width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
        await Emulation.setTouchEmulationEnabled({ enabled: true, maxTouchPoints: 5 });
        await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev, 'startup', 'liveList', 'liveListLoaded', 'settings');
        await post(`/api/board/${B}/subscribe`, { subscriber_id: 'Writer', job_title: 'Writer' });
        const add = title => post(`/api/board/${B}/tasks`, { title, body: 'x', created_by: 'Operator', priority: 'medium' });
        const ids = {};
        for (let i = 1; i <= 40; i++) ids[`Task m${String(i).padStart(2, '0')}`] = (await add(`Task m${String(i).padStart(2, '0')}`)).id;
        await ev(`window.openTeamPage('${B}', { tab: 'tasks' }); true`);
        await waitFor(`${ROWS}.length >= 30`, 'the rows', 10000);
        await ev(framesJs(5));
        const order = await ev(NAMES), from = order.length - 10;
        await ev(`(() => { const r = ${ROWS}[${from}]; let s = r.parentElement; while (s && !(s.scrollHeight > s.clientHeight + 4 && /auto|scroll/.test(getComputedStyle(s).overflowY))) s = s.parentElement; window.__box = s; s.scrollTop += r.getBoundingClientRect().top - s.getBoundingClientRect().top; return true; })()`);
        await ev(framesJs(5));
        const held = order[from - 1], reading = await ev(`${ROWS}.find(x => x.getBoundingClientRect().top >= window.__box.getBoundingClientRect().top - 0.5).textContent.match(/Task \\w+/)[0]`);
        assert.equal(reading, order[from], 'the tenth row from the end is the first in view');
        for (let i = 1; i <= 20; i++) await add(`Task new${i}`);
        for (const t of order.slice(from)) await post(`/api/board/${B}/tasks/${ids[t]}/cancel`, { subscriber_id: 'Operator', message: 'left' });
        await ev(`window.dispatchEvent(new Event('focus')); true`);
        await waitFor(`${NAMES}.includes('Task new20') && !${NAMES}.some(n => ${JSON.stringify(order.slice(from))}.includes(n))`, 'the redraw', 10000);
        await ev(framesJs(6));
        const now = await ev(`(() => { const r = ${ROWS}.find(x => x.textContent.includes('${held}')), b = window.__box.getBoundingClientRect(), q = r.getBoundingClientRect(); return { top: Math.round(q.top - b.top), bottom: Math.round(q.bottom - b.top), view: window.__box.clientHeight }; })()`);
        assert.ok(now.bottom > 0 && now.top < now.view, `${held}, the row above the ones that left, is off the screen: ${JSON.stringify(now)}`);
        console.log('PASS the row above a bulk cancel at the list end stays on screen at 390');
    } finally { await removeBoards(ev, [B]).catch(() => {}); await client.close(); }
})().catch(e => { console.error(e.message || e); process.exit(1); });
