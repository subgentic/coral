// Task #23134 (from #23116): Saved draws its list again when the computer's review-file read settles, and that replaces each row. A ⋯ pressed just before
// (its menu code still loading) must still open: the menu of the row's new ⋯, found by its key, not of the detached one. Two redraws: the same list's rows
// swapped (swapRows), and the whole list replaced by a new one (Saved's page builds a new host). Each at 1280 with a mouse. Isolated dev server.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const { coralReady } = require('./helpers/wait');
const BASE = require('./test_base').BASE;
(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        await Emulation.setDeviceMetricsOverride({ width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
        for (const redraw of ['swap', 'replace']) {
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev);
            await ev(`(async () => { const S = window.__coralStatic || '/static/', R = await import(S + 'inbox_row.js'), saved = await import(S + 'saved_ledger.js');
                window.__done = 0; const facts = { kind: 'message', key: 'm1', name: 'Saved one', label: 'Saved one', text: 'a saved line', open: () => {}, more: [{ label: 'Mark done', title: 'Mark done', run: () => { window.__done++; } }] };
                window.__row = () => R.rowOf(saved.toRow(facts), { phone: false }).row;
                window.__list = () => R.rowList({ tag: 'div', label: 'Saved, 1', star: true, cls: 'saved-ledger' });
                const box = document.createElement('div'); box.id = 'redraw-fixture'; box.style.cssText = 'position:fixed;inset:0;z-index:10000;padding:12px;background:var(--bg-primary)'; document.body.append(box);
                const list = window.__list(); box.append(list); list.append(window.__row()); return true; })()`);
            await waitFor(`document.querySelectorAll('#redraw-fixture .ir-row .ir-more').length === 1`, redraw + ': the row and its More');
            // press More, then redraw in the same task: the menu code is still loading when the row is replaced
            await ev(`(async () => { const S = window.__coralStatic || '/static/', R = await import(S + 'inbox_row.js'), box = document.getElementById('redraw-fixture'), old = box.querySelector('.ir-list');
                box.querySelector('.ir-more').click();
                if (${JSON.stringify(redraw)} === 'swap') R.swapRows(old, [window.__row()]); else { const list = window.__list(); list.append(window.__row()); old.replaceWith(list); }
                return true; })()`);
            const state = async () => ev(`(() => { const t = document.querySelector('#redraw-fixture .ir-more'), items = [...document.querySelectorAll('#redraw-fixture [role=menuitem]')].filter(b => b.getClientRects().length).map(b => b.textContent.trim()); return { expanded: t?.getAttribute('aria-expanded'), items }; })()`);
            try { await waitFor(`[...document.querySelectorAll('#redraw-fixture [role=menuitem]')].some(b => b.getClientRects().length)`, redraw + ': the menu opens on the new row', 2000); }
            catch (e) { assert.fail(`${redraw}: More pressed right before the redraw opens the new row's menu ${JSON.stringify(await state())}`); }
            const s = await state();
            assert.equal(s.expanded, 'true', `${redraw}: the new row's More is the open one ${JSON.stringify(s)}`);
            assert.deepEqual(s.items, ['Mark done'], `${redraw}: its items are the row's ${JSON.stringify(s)}`);
            await ev(`[...document.querySelectorAll('#redraw-fixture [role=menuitem]')].find(b => b.getClientRects().length).click(), true`);
            assert.equal(await ev(`window.__done`), 1, `${redraw}: Mark done runs once from the new row's menu`);
        }
        console.log('PASS saved more redraw');
    } finally { await client.close(); }
})().catch(e => { console.error(e); process.exit(1); });
