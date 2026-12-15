// Task #26734: the Needs you toolbar's Computer select (#inbox-needs-server) was rebuilt on every draw, about 145 times a minute under live updates (91% of the page's node
// churn in the walk, task #26717). Replacing a select's options closes it when it is open, so a phone's Computer picker could close in the person's hand. A toolbar drawn
// 145 times (a minute of live updates) with the same two computers must leave the select, and every option in it, as they are; a new computer still adds its option.
// 1280 and 390.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;
const { coralReady } = require('./helpers/wait');

const S = `(window.__coralStatic || '/static/')`;
const BUILD = `(async () => {
    const IT = await import(${S} + 'inbox_toolbar.js'), { state } = await import(${S} + 'state.js'), NF = await import(${S} + 'needs_filters.js');
    state.hub = { id: 'hub-test' }; state.servers = [{ id: 'mac-a', label: 'Studio Mac', status: 'online' }, { id: 'mini-b', label: 'Mac mini', status: 'online' }];
    document.getElementById('sel-host')?.remove();
    const host = document.createElement('div'); host.id = 'sel-host'; host.style.cssText = 'position:fixed;inset:0;z-index:99999;background:var(--bg-primary)'; document.body.append(host);
    const tb = IT.folderToolbar({ idp: 'inbox-needs', noun: 'agent', searchLabel: 'Search waiting on you', fields: [{ type: 'select', key: 'team', id: 'inbox-needs-team', label: 'Team', values: [], labels: {}, any: 'Any team' }], model: { EMPTY: NF.EMPTY, clean: NF.clean, chips: NF.chips, isFiltered: NF.isFiltered, without: NF.without } }, () => {});
    const draw = () => tb.draw({ filters: { ...NF.EMPTY, server: 'mini-b' }, options: { team: { values: ['t1', 't2'], labels: { t1: 'harbor-web', t2: 'checkout-api' } } } });
    host.append(draw());
    draw();
    host.querySelector('.list-bar-toggle').click();
    const sel = document.querySelector('#sel-host #inbox-needs-server');
    window.__sel = { tb, draw, state, sel, options: [...sel.options], changes: 0 };
    new MutationObserver(ms => { window.__sel.changes += ms.length; }).observe(sel, { childList: true, subtree: true, attributes: true, characterData: true });
    return sel ? sel.options.length : 0;
})()`;

(async () => {
    const { client, Page, Runtime, Emulation, ev, PRELOAD, install } = await connect();
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        for (const [w, h, mobile] of [[1280, 800, false], [390, 800, true]]) {
            const at = `${w} px: `;
            await Emulation.setDeviceMetricsOverride({ width: w, height: h, deviceScaleFactor: 1, mobile });
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev);
            const n = await ev(BUILD);
            assert.ok(n >= 3, at + 'the Computer select lists Any computer and the two computers: ' + n);
            const picker = await Runtime.evaluate({ userGesture: true, expression: `(() => {
                const s = window.__sel.sel;
                s.focus();
                s.showPicker();
                return s.matches(':open');
            })()` });
            assert.equal(picker.result.value, true, at + 'Computer picker opened ' + JSON.stringify(picker));
            await ev(`(async () => {
                const x = window.__sel, start = performance.now();
                for (let i = 1; i <= 145; i++) {
                    await new Promise(resolve => setTimeout(resolve, start + i * 60000 / 145 - performance.now()));
                    x.draw();
                    if (x.changes) break; // the 60 s hold runs whether or not the OS keeps its popup open (macOS headless Chrome closes a native popup by itself, task #26797)
                }
                x.elapsed = performance.now() - start;
            })()`);
            const after = await ev(`(() => { const x = window.__sel, now = document.querySelector('#sel-host #inbox-needs-server'); return { elapsed: x.elapsed, open: now.matches(':open'), same: now === x.sel, optionsSame: now.options.length === x.options.length && x.options.every((o, i) => now.options[i] === o), changes: x.changes, value: now.value, focused: document.activeElement === now }; })()`);
            console.log(`MEASURE ${at}145 draws with the same computers: ${after.changes} change(s) to the select, same element ${after.same}, same options ${after.optionsSame}`);
            assert.ok(after.same, at + 'the select is the same element after 145 draws');
            assert.ok(after.optionsSame && after.changes === 0, at + 'its options were left in place (replacing them closes an open select): ' + JSON.stringify(after));
            assert.ok(after.elapsed >= 59998, at + 'the select was watched for the full 60 s: ' + JSON.stringify(after));
            // The OS's own popup is not the product's: macOS headless Chrome closes a native showPicker() popup after about 400 ms with nothing touched (changes 0, same element), so the open
            // state is asserted where the popup stays open (Windows, Linux); everywhere the 0 changes, same element, same options, value and focus above and below are the claim (task #26797).
            if (process.platform !== 'darwin') assert.ok(after.open, at + 'picker stayed open for 60 s: ' + JSON.stringify(after));
            assert.equal(after.value, 'mini-b', at + 'the chosen computer is kept');
            assert.ok(after.focused, at + 'the select keeps the keyboard');
            // a computer joins: its option is added, the choice is kept
            const joined = await ev(`(() => { const x = window.__sel; x.state.servers = [...x.state.servers, { id: 'pc-c', label: 'Windows PC', status: 'online' }]; x.draw(); const s = document.querySelector('#sel-host #inbox-needs-server'); return { labels: [...s.options].map(o => o.textContent), value: s.value }; })()`);
            assert.ok(joined.labels.includes('Windows PC') && joined.value === 'mini-b', at + 'a new computer is offered and the choice is kept: ' + JSON.stringify(joined));
        }
        console.log('PASS Needs you Computer select: left in place through 145 draws at 1280 and 390, its choice and keyboard kept; a new computer still adds its option');
    } finally { await client.close(); }
})().catch(e => { console.error(e); process.exit(1); });
