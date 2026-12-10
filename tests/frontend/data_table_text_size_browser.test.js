// A table folds (links and buttons become 44 px targets) when its box is narrower than foldAt rem, and a new root font size (the text size setting, 200% text) does not resize the box, so the box's own observer never said so:
// a table stayed unfolded, its buttons 36 px, until something else resized it (task #25626: text200_wide met it as a red that came and went). A fixture table in a box 900 px wide (no scrollbar and a pinned height, so nothing else resizes it): unfolded at 16 px (40 rem = 640 px), folded
// once the root font is 32 px (1280 px) with no other change, and unfolded again when the size goes back.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;
const { coralReady, framesJs } = require('./helpers/wait');
(async () => {
    const { client, Page, Emulation, ev, PRELOAD, install } = await connect();
    const MOD = `(window.__coralStatic || '/static/')`;
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        await Emulation.setDeviceMetricsOverride({ width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
        await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev, 'startup', 'liveList', 'liveListLoaded', 'settings');
        await ev(`(async () => { const DT = await import(${MOD} + 'data_table.js'); document.getElementById('dt-host')?.remove(); localStorage.removeItem('coral-dt-widths:Text size');
            const host = document.createElement('div'); host.id = 'dt-host'; host.style.cssText = 'position:fixed;top:60px;left:20px;width:900px;bottom:20px;overflow:hidden;background:var(--bg-primary);z-index:9999';
            const pin = document.createElement('style'); pin.id = 'dt-pin'; pin.textContent = '#dt-host .dt-box{height:300px;box-sizing:border-box;overflow:hidden}'; document.head.append(pin);
            document.body.append(host);
            const rows = [1, 2, 3].map(i => ({ id: i, name: 'A task called number ' + i, state: 'Queued', who: 'someone' }));
            const def = { name: { key: 'name', label: 'Task', primary: true, width: 'grow', sort: true, field: 'name', cell: r => DT.primaryButton(r.name, 'Open ' + r.name) } };
            for (const k of ['state', 'who']) def[k] = { key: k, label: k[0].toUpperCase() + k.slice(1), sort: true, field: k, width: 'content' };
            const t = DT.dataTable({ label: 'Text size', columns: ['state', 'name', 'who'].map(k => def[k]), rows, rowKey: r => 'r' + r.id, open: () => {}, rowName: r => r.name, state: DT.tableState() });
            host.append(t.bar, t.selectButton, t.el); return true; })()`);
        await ev(framesJs(6));
        const folded = () => ev(`document.querySelector('#dt-host .dt-box').classList.contains('dt-folded')`);
        const state = () => ev(`(() => { const b = document.querySelector('#dt-host .dt-box'); return JSON.stringify({ box: b.clientWidth, table: Math.round(b.querySelector('.dt-table').getBoundingClientRect().width), folded: b.classList.contains('dt-folded'), btn: [...b.querySelectorAll('.dt-primary')].map(x => Math.round(x.getBoundingClientRect().height)) }); })()`);
        assert.equal(await folded(), false, 'at 16 px text a box 900 px wide is wider than 40 rem: not folded ' + await state());
        await ev(`document.documentElement.style.fontSize = '32px'; true`); await ev(framesJs(6));
        assert.equal(await folded(), true, 'at 32 px text the same box is narrower than 40 rem: folded, without anything resizing the box ' + await state());
        await ev(`document.documentElement.style.fontSize = ''; true`); await ev(framesJs(6));
        assert.equal(await folded(), false, 'back at 16 px it is unfolded again');
    } finally { await client.close(); }
    console.log('data_table_text_size_browser: ok');
})().catch(e => { console.error(e && e.message || e); process.exit(1); });
