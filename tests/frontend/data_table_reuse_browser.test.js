// Task #25794 (slice 6d): a table that opts in with cfg.reuse = { sig(row) } keeps the node of a row whose facts did not change when it is drawn again (a new dataTable with the same state), the focus stays on the control that had it,
// and a click on the kept row runs the callbacks of the NEW draw (open, and a cell that reads its row and env through the cell's third argument), never the last draw's. A row whose facts changed is a new node. Real page, real data_table.js.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;
const { coralReady, framesJs } = require('./helpers/wait');

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const S = `(window.__coralStatic || '/static/')`;
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        await Emulation.setDeviceMetricsOverride({ width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
        await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev, 'startup', 'liveList', 'liveListLoaded', 'settings');
        const out = await ev(`(async () => {
            const DT = await import(${S} + 'data_table.js');
            const host = document.createElement('div'); host.id = 'reuse-host'; document.body.append(host);
            const state = DT.tableState(), log = [];
            const draw = (tag, rows) => {
                const t = DT.dataTable({ label: 'Reuse ' + tag, rows, rowKey: r => r.id, rowName: r => r.name, state, fold: 'none',
                    open: r => log.push('open:' + tag + ':' + r.name),
                    reuse: { sig: r => JSON.stringify(r), env: { tag } },
                    columns: [
                        { key: 'name', label: 'Name', primary: true, width: 'grow', cell: r => r.name },
                        { key: 'act', label: 'Act', cell: (r, _c, row) => { const b = document.createElement('button'); b.type = 'button'; b.className = 'reuse-act'; b.textContent = 'Act ' + r.id; b.addEventListener('click', e => { e.stopPropagation(); log.push('act:' + row.cfg.reuse.env.tag + ':' + row.r.name); }); return b; } },
                        { key: 'open', label: 'Open', cell: (r, _c, row) => { const b = document.createElement('button'); b.type = 'button'; b.className = 'reuse-open'; b.textContent = 'Open'; b.addEventListener('click', e => { e.stopPropagation(); row.open(); }); return b; } },
                    ] });
                host.replaceChildren(t.el); return t;
            };
            // 1. before the lazy module is in: a repaint rebuilds every row, and its clicks are the new draw's
            const early = {};
            draw('a', [{ id: 1, name: 'One' }, { id: 2, name: 'Two' }]);
            for (const id of [1, 2]) host.querySelector('tr.dt-row[data-key="' + id + '"]').__mark = 'early' + id;
            draw('b', [{ id: 1, name: 'One' }, { id: 2, name: 'Two' }]);
            early.kept = [1, 2].map(id => host.querySelector('tr.dt-row[data-key="' + id + '"]').__mark || null);
            host.querySelector('tr.dt-row[data-key="1"]').click(); host.querySelector('tr.dt-row[data-key="2"] .reuse-act').click();
            early.log = log.splice(0); early.rows = host.querySelectorAll('tr.dt-row').length;
            const IO = await import(${S} + 'import_once.js'); await IO.importOnce('./data_table_reuse.js'); // now it is in
            draw('seed', [{ id: 1, name: 'One' }, { id: 2, name: 'Two' }, { id: 3, name: 'Three' }]); // saved from this draw on
            draw('old', [{ id: 1, name: 'One' }, { id: 2, name: 'Two' }, { id: 3, name: 'Three' }]);
            const rowOf = id => host.querySelector('tr.dt-row[data-key="' + id + '"]');
            for (const id of [1, 2, 3]) rowOf(id).__mark = 'row' + id;
            rowOf(2).querySelector('.reuse-act').focus();
            const focusedBefore = document.activeElement === rowOf(2).querySelector('.reuse-act');
            draw('new', [{ id: 1, name: 'One' }, { id: 2, name: 'Two' }, { id: 3, name: 'Three!' }]); // row 3's facts changed
            await new Promise(r => queueMicrotask(r));
            const kept = [1, 2, 3].map(id => rowOf(id).__mark || null);
            const focusKept = document.activeElement === rowOf(2).querySelector('.reuse-act');
            rowOf(1).click(); rowOf(2).querySelector('.reuse-act').click(); rowOf(2).querySelector('.reuse-open').click(); rowOf(3).click();
            const names = [...host.querySelectorAll('tr.dt-row .dt-td:first-child')].map(td => td.textContent.trim());
            const rowCount = host.querySelectorAll('tr.dt-row').length;
            // 3. a selectable table: a kept row's checkbox updates this draw's table (the head's tick, the owner's onChange), not the draw that built it
            const sst = DT.tableState(), slog = [];
            const sdraw = tag => { const t = DT.dataTable({ label: 'Sel ' + tag, rows: [{ id: 1, name: 'One' }, { id: 2, name: 'Two' }], rowKey: r => r.id, rowName: r => r.name, state: sst, fold: 'none', reuse: { sig: r => JSON.stringify(r) }, selectable: { canSelect: () => true, onChange: keys => slog.push('sel:' + tag + ':' + keys.size) }, columns: [{ key: 'name', label: 'Name', primary: true, width: 'grow', cell: r => r.name }] }); host.replaceChildren(t.el); return t; };
            sdraw('seed'); sdraw('old'); slog.length = 0;
            const srow = id => host.querySelector('tr.dt-row[data-key="' + id + '"]'); srow(2).__mark = 'kept2';
            sdraw('new'); slog.length = 0;
            const sel = { sameNode: srow(2).__mark === 'kept2' };
            srow(2).querySelector('.dt-check input').click();
            sel.on = { log: slog.splice(0), row: srow(2).classList.contains('dt-selected'), head: host.querySelector('.dt-check-all').indeterminate };
            srow(2).querySelector('.dt-check input').click();
            sel.off = { log: slog.splice(0), row: srow(2).classList.contains('dt-selected'), head: host.querySelector('.dt-check-all').indeterminate };
            return { sel, early, focusedBefore, kept, focusKept, log, names, rows: rowCount };
        })()`);
        assert.deepEqual(out.early, { kept: [null, null], log: ['open:b:One', 'act:b:Two'], rows: 2 }, 'before the module is in, a repaint rebuilds both rows and clicks run the new draw: ' + JSON.stringify(out.early));
        assert.equal(out.focusedBefore, true, 'the control had the focus');
        assert.deepEqual(out.kept, ['row1', 'row2', null], 'rows 1 and 2 keep their node, the changed row 3 is a new one: ' + JSON.stringify(out));
        assert.equal(out.focusKept, true, 'the focus is still on the same control');
        assert.deepEqual(out.log, ['open:new:One', 'act:new:Two', 'open:new:Two', 'open:new:Three!'], 'every click runs the new draw\'s callbacks: ' + JSON.stringify(out.log));
        assert.deepEqual(out.names, ['One', 'Two', 'Three!']);
        assert.equal(out.rows, 3);
        assert.deepEqual(out.sel, { sameNode: true, on: { log: ['sel:new:1'], row: true, head: true }, off: { log: ['sel:new:0'], row: false, head: false } }, 'a kept row\'s checkbox updates the new draw\'s table: ' + JSON.stringify(out.sel));
        console.log('data_table reuse: ok');
    } finally { try { await client.close(); } catch {} }
})().catch(e => { console.error(e); process.exit(1); });
