// Task #26696: nothing moves while you read. Inbox Goals draws one row list per goal under one scroller, and each goal's list is redrawn on its own (swapRows). When the row
// at the top of the view belonged to another goal's list, swapRows did not find it and put back the old scrollTop number, so a row added to or taken from a goal above moved the
// row being read by a row's height (72 px in the walk, task #26679). Rows are added and removed above the reading row, in another list and in its own: its top must move by 0 px.
// 1280 and 390.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;
const { coralReady } = require('./helpers/wait');

const BUILD = `(async () => {
    const R = await import((window.__coralStatic || '/static/') + 'inbox_row.js');
    document.getElementById('ir-host')?.remove();
    const host = document.createElement('div'); host.id = 'ir-host'; host.style.cssText = 'position:fixed;inset:0;z-index:99999;overflow:auto;overflow-anchor:none;background:var(--bg-primary)'; document.body.append(host);
    const model = key => ({ kind: 'item', file: 'html', key, title: 'plan ' + key, open: { run() {} }, team: { text: 'harbor-web' }, agent: { name: 'UI Dev' }, status: { text: 'To review', tone: 'blue' }, time: { at: new Date().toISOString() } });
    const rows = (goal, n, from = 0) => Array.from({ length: n }, (_, i) => R.rowOf(model(goal + ':' + (from + i))).row);
    const lists = {};
    for (const goal of ['a', 'b', 'c']) { const h = document.createElement('h3'); h.textContent = 'Goal ' + goal; h.style.margin = '12px 16px'; const list = R.rowList({ label: 'Goal ' + goal, cls: 'keep-' + goal }); list.append(...rows(goal, goal === 'c' ? 20 : 8)); host.append(h, list); lists[goal] = list; }
    window.__keep = { R, rows, lists, host };
    return true;
})()`;
// the reading row: goal c's fourth row, scrolled to sit 10 px under the top of the view
const READ = `document.querySelector('[data-row-key="c:3"]')`;
const top = `Math.round(${READ}.getBoundingClientRect().top * 10) / 10`;

(async () => {
    const { client, Page, Emulation, ev, PRELOAD, install } = await connect();
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        for (const [w, h, mobile] of [[1280, 700, false], [390, 700, true]]) {
            await Emulation.setDeviceMetricsOverride({ width: w, height: h, deviceScaleFactor: 1, mobile });
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev);
            assert.equal(await ev(BUILD), true);
            await ev(`(() => { const { host } = window.__keep; host.scrollTop += ${READ}.getBoundingClientRect().top - host.getBoundingClientRect().top - 10; return true; })()`);
            const start = await ev(top);
            const want = await ev(`window.__keep.host.getBoundingClientRect().top + 10`); assert.ok(Math.abs(start - want) <= 1, `${w} px: the reading row sits 10 px under the top of the view (top ${start} px, want ${want} px)`);
            const steps = [
                ['two rows added to goal a, above', `R.swapRows(lists.a, rows('a', 10))`],
                ['five rows taken from goal a, above', `R.swapRows(lists.a, rows('a', 5))`],
                ['goal b redrawn with one row more', `R.swapRows(lists.b, rows('b', 9))`],
                ['a row added above it in its own goal', `R.swapRows(lists.c, [...rows('c', 1, 90), ...rows('c', 20)])`],
                ['that row taken away again', `R.swapRows(lists.c, rows('c', 20))`],
            ];
            for (const [what, js] of steps) {
                await ev(`(() => { const { R, rows, lists } = window.__keep; ${js}; return true; })()`);
                const now = await ev(top);
                console.log(`MEASURE ${w} px: ${what}: the reading row moved ${Math.round((now - start) * 10) / 10} px`);
                assert.equal(now, start, `${w} px: ${what}: the reading row stays where it was (top ${start} px, now ${now} px)`);
            }
        }
        console.log('PASS Inbox lists keep the reading row in place: rows added and taken above it, in another goal\'s list and in its own, move it 0 px at 1280 and 390');
    } finally { await client.close(); }
})().catch(e => { console.error(e); process.exit(1); });
