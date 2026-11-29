// Task #22460: a control the row hides at rest (an off star, the hover actions) shows the moment the row takes focus, so Tab from the row's name lands on it with no wait; in a list
// and in a table row, where the star keeps its native button role inside its cell; after a redraw (swapRows) the new row's hidden star takes the keyboard back. One Tab key, no sleep: a .btn transition on visibility kept the star hidden for 0.15 s and Tab skipped it.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;
const { coralReady } = require('./helpers/wait');

const BUILD = `(async () => {
    const R = await import((window.__coralStatic || '/static/') + 'inbox_row.js');
    document.getElementById('ir-host')?.remove();
    const host = document.createElement('div'); host.id = 'ir-host'; host.style.cssText = 'position:fixed;inset:0;z-index:99999;overflow:auto;background:var(--bg-primary);padding:16px 0'; document.body.append(host);
    const model = key => ({ kind: 'item', file: 'html', key, title: 'checkout-mock-v3.html', open: { run() {} }, star: { on: false, run() {} }, team: { text: 'harbor-web' }, agent: { name: 'UI Dev' }, status: { text: 'To review', tone: 'blue' }, time: { at: new Date().toISOString() }, actions: [{ label: 'Mark read', run() {} }] });
    const list = R.rowList({ label: 'List', star: true, cls: 'ir-focus-list' }); list.append(R.rowOf(model('l:1')).row); host.append(list);
    const table = R.rowList({ label: 'Table', star: true, table: true, cls: 'ir-focus-table' });
    table.append(R.rowHeader({ columns: [{ key: 'name', label: 'Name' }, { key: 'star', label: 'Star', hideLabel: true }, { key: 'team', label: 'Team' }, { key: 'agent', label: 'By' }, { key: 'status', label: 'Status' }, { key: 'time', label: 'Updated' }] }), R.rowOf(model('t:1'), { phone: false, table: true }).row); host.append(table);
    window.__irFocus = { R, model };
    return true;
})()`;

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const { Input } = client;
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD }); await Emulation.setFocusEmulationEnabled({ enabled: true });
        await Emulation.setDeviceMetricsOverride({ width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
        await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev);
        assert.equal(await ev(BUILD), true);
        for (const scope of ['.ir-focus-list', '.ir-focus-table']) {
            assert.equal(await ev(`getComputedStyle(document.querySelector('${scope} .ir-star')).visibility`), 'hidden', `${scope}: an off star is hidden at rest`);
            assert.ok(await ev(`!/visibility|all/.test(getComputedStyle(document.querySelector('${scope} .ir-star')).transitionProperty)`), `${scope}: the star's visibility does not ease`);
            await ev(`document.querySelector('${scope} .ir-name').focus(); true`);
            await Input.dispatchKeyEvent({ type: 'keyDown', key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 }); await Input.dispatchKeyEvent({ type: 'keyUp', key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 });
            assert.ok(await ev(`document.activeElement === document.querySelector('${scope} .ir-star')`), `${scope}: Tab from the name lands on the star at once, not past it: ${await ev(`document.activeElement?.className`)}`);
            assert.equal(await ev(`document.activeElement.getAttribute('role')`), null, `${scope}: the star is a native button`);
        }
        assert.equal(await ev(`document.querySelector('.ir-focus-table .ir-star').parentElement.getAttribute('role')`), 'cell', 'the table star sits in a cell of its own');
        // a redraw (swapRows) while the off star has the keyboard: the new row's star takes it back, though it is hidden at rest (a hidden element takes no focus)
        for (const scope of ['.ir-focus-list', '.ir-focus-table']) {
            await ev(`document.querySelector('${scope} .ir-name').focus(); document.querySelector('${scope} .ir-star').focus(); true`); // the name first: the row's focus shows the star, and a shown star takes the focus
            assert.equal(await ev(`document.activeElement === document.querySelector('${scope} .ir-star')`), true, `${scope}: the star has the keyboard before the redraw`);
            assert.ok(await ev(`(() => { const { R, model } = window.__irFocus, list = document.querySelector('${scope}'), table = list.classList.contains('ir-table'), key = table ? 't:1' : 'l:1', row = R.rowOf(model(key), { phone: false, table }).row; R.swapRows(list, [row]); return document.activeElement === row.querySelector('.ir-star'); })()`), `${scope}: after a redraw the keyboard is on the new row's star, not the page: ${await ev(`document.activeElement?.tagName + ' ' + document.activeElement?.className`)}`);
            assert.ok(await ev(`!document.querySelector('${scope} .ir-refocus')`), `${scope}: the redraw's mark is gone`);
        }
        console.log('PASS inbox_row focus: an off star shows at once on the row\'s focus and takes Tab, in a list and in a table, keeps its button role in its cell, and takes the keyboard back after a redraw');
    } finally { await client.close(); }
})().catch(e => { console.error(e); process.exit(1); });
