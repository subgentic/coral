// A kind saved as the Needs you filter is the kind the Kind control names (task #23567, QA Engineer on task #23551): with "Question" kept in this browser and no question waiting, the list is filtered and
// empty, and the control said "Kind: All" because its menu listed only the kinds that had rows. It says "Kind: Question", its menu has Question checked (0), and picking All clears it. 1280 and 390 px.
// Isolated dev server, no agents: the filter is the only thing saved.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;
const { coralReady } = require('./helpers/wait');

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const S = `(window.__coralStatic || '/static/')`;
    const save = f => ev(`import(${S} + 'needs_filters.js').then(m => { m.saveFilters({ ...m.EMPTY, ...${f} }); return true; })`);
    const kind = `(() => { const c = document.querySelector('#group-table-view .needs-ledger-toolbar .inbox-kind-control'), b = c && c.querySelector(':scope > button'); return { seen: !!b && b.getClientRects().length > 0, text: b ? b.textContent.trim() : '', name: b ? b.getAttribute('aria-label') : '', checked: c ? [...c.querySelectorAll('[role=menuitemcheckbox][aria-checked=true]')].map(i => i.textContent.trim()) : [] }; })()`;
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        for (const [w, h, mobile] of [[1280, 800, false], [390, 844, true]]) {
            const at = `${w} px: `;
            await Emulation.setDeviceMetricsOverride({ width: w, height: h, deviceScaleFactor: 1, mobile }); await Emulation.setTouchEmulationEnabled({ enabled: mobile });
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev, 'startup', 'liveList', 'liveListLoaded', 'settings');
            await ev(`localStorage.setItem('coral-inbox-needs-tab', 'you'); true`);
            await save(`{ kind: 'question' }`);
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev, 'startup', 'liveList', 'liveListLoaded', 'settings');
            await ev(`window.switchNavTab('hub-inbox'); import(${S} + 'inbox_tab.js').then(m => m.selectInboxTab('needs')).then(() => true)`);
            await waitFor(`!!document.querySelector('#group-table-view > .empty-state') && !!document.querySelector('#group-table-view .needs-ledger-toolbar .inbox-kind-control > button')`, `${at}the empty Needs you and its Kind control`, 15000);
            const k = await ev(kind);
            assert.deepEqual({ seen: k.seen, text: k.text, name: k.name, checked: k.checked }, { seen: true, text: 'Kind: Question', name: 'Kind: Question', checked: ['Question 0'] }, `${at}the saved kind is the one the control names and its menu checks: ${JSON.stringify(k)}`);
            await ev(`document.querySelector('#group-table-view .inbox-kind-control > button').click(); true`);
            await waitFor(`[...document.querySelectorAll('#group-table-view .inbox-kind-control [role=menuitemcheckbox]')].some(i => i.getClientRects().length && i.textContent.trim() === 'All')`, `${at}the Kind menu`, 5000);
            await ev(`[...document.querySelectorAll('#group-table-view .inbox-kind-control [role=menuitemcheckbox]')].find(i => i.textContent.trim() === 'All').click(); true`);
            await waitFor(`document.querySelector('#group-table-view .inbox-kind-control > button')?.textContent.trim() === 'Kind: All'`, `${at}picking All says All again`, 5000);
            const after = await ev(kind);
            assert.deepEqual(after.checked, ['All'], `${at}and checks All: ${JSON.stringify(after)}`);
            await save(`{}`);
        }
        console.log('PASS needs_kind_saved_label: a saved kind is named by the Kind control and checked in its menu, at 1280 and 390');
    } finally { await client.close(); }
})().catch(e => { console.error(e); process.exit(1); });
