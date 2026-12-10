// One failed build must not leave a folder empty (task #25658, the likely cause of task #25430): drawTable wrote its "drawn" signature before it built the rows, so when a row builder threw, every later refresh
// with the same data was skipped and the folder stayed empty. A stand-in group source whose node() throws once is opened and refreshed: the signature is not kept, the next draw builds the rows, and a refresh
// of the same data after that is still skipped (the rows are the same node). 1280 px.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;
const { coralReady } = require('./helpers/wait');

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const S = `(window.__coralStatic || '/static/')`;
    const problems = [];
    const check = (ok, msg) => { if (!ok) problems.push(msg); };
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        await Emulation.setDeviceMetricsOverride({ width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
        await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev, 'startup', 'settings');
        await ev(`(async () => { const G = await import(${S} + 'sidebar_groups.js'); window.__G = G; window.__fail = true; window.__builds = 0;
            G.registerGroupSource('zz-fail', { keys: () => ['k'], redraw() {}, isEmpty: () => false, showList() {}, empty() {},
                table: () => ({ title: 'Stand-in', noun: ['item', 'items'], count: 1, rows: [{ id: 1 }], empty: null, signature: 'same', node: () => { window.__builds++; if (window.__fail) throw new Error('row builder failed'); const d = document.createElement('div'); d.className = 'zz-rows'; d.textContent = 'a row'; return d; } }) });
            window.__thrown = ''; try { G.openGroupTable('zz-fail', 'k'); } catch (e) { window.__thrown = String(e.message); } return true; })()`);
        const first = await ev(`({ thrown: window.__thrown, drawn: document.getElementById('group-table-view').dataset.drawn === undefined ? 'unset' : 'set', rows: !!document.querySelector('#group-table-view .zz-rows'), builds: window.__builds })`);
        check(first.thrown.includes('row builder failed') || first.builds > 0, `the stand-in's builder ran: ${JSON.stringify(first)}`);
        check(first.drawn === 'unset', `a failed build does not keep the drawn signature: ${JSON.stringify(first)}`);
        await ev(`window.__fail = false; try { window.__G.openGroupTable('zz-fail', 'k'); } catch (e) {} true`);
        await waitFor(`!!document.querySelector('#group-table-view .zz-rows')`, 'the next draw builds the rows', 5000);
        await ev(`window.__rowsNode = document.querySelector('#group-table-view .zz-rows'); window.__b2 = window.__builds; window.__G.refreshGroupTable('zz-fail'); true`);
        const again = await ev(`({ same: window.__rowsNode === document.querySelector('#group-table-view .zz-rows'), builds: window.__builds - window.__b2 })`);
        check(again.same && again.builds === 0, `a refresh of the same data is still skipped once the rows are there: ${JSON.stringify(again)}`);
    } finally { await client.close(); }
    if (problems.length) { console.error('FAIL\n  ' + problems.join('\n  ')); process.exit(1); }
    console.log('group_table_failed_build_browser: ok');
})().catch(e => { console.error(e); process.exit(1); });
