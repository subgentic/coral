// Task #23526: an open row menu survives a redraw that replaces the WHOLE list (Needs you is rebuilt as a new list), and the keyboard stays where it was:
// on the same action (the next Enter runs it, not the first one), on the toggle when that action is gone, and where it was when it was outside the menu. One press of More, no retry.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;
const { coralReady } = require('./helpers/wait');

const BUILD = `(async () => {
    const R = await import((window.__coralStatic || '/static/') + 'inbox_row.js');
    (await import((window.__coralStatic || '/static/') + 'menu_button.js')).closeMenus(); // the last case's open menu must not reopen on this case's rows
    document.getElementById('ir-host')?.remove();
    const host = document.createElement('div'); host.id = 'ir-host'; host.style.cssText = 'position:fixed;inset:0;z-index:99999;overflow:auto;background:var(--bg-primary);padding:16px'; document.body.append(host);
    window.__ran = [];
    const model = labels => ({ kind: 'item', file: 'html', key: 'k:1', title: 'checkout-mock-v3.html', open: { run() {} }, team: { text: 'harbor-web' }, agent: { name: 'UI Dev' }, status: { text: 'To review', tone: 'blue' }, time: { at: new Date().toISOString() }, actions: labels.map(label => ({ label, run() { window.__ran.push(label); } })) });
    const draw = labels => { const list = R.rowList({ label: 'List', cls: 'nl-list' }); list.append(R.rowOf(model(labels), { phone: true }).row); const old = host.querySelector('.nl-list'); if (old) old.replaceWith(list); else host.prepend(list); return list; }; // only the list is replaced: the control outside it is never moved
    const outside = document.createElement('button'); outside.id = 'outside'; outside.textContent = 'Elsewhere'; host.append(outside);
    window.__irRedraw = { draw };
    draw(['Alpha', 'Beta', 'Gamma']);
    return true;
})()`;
const ACTIVE = `(() => { const a = document.activeElement; return a ? (a.id || a.getAttribute('aria-label') || a.textContent.trim()) : null; })()`;

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const { Input } = client;
    const key = k => Input.dispatchKeyEvent({ type: 'keyDown', key: k, code: k, windowsVirtualKeyCode: k === 'Enter' ? 13 : 0, text: k === 'Enter' ? '\r' : undefined }).then(() => Input.dispatchKeyEvent({ type: 'keyUp', key: k, code: k, windowsVirtualKeyCode: k === 'Enter' ? 13 : 0 }));
    const openMore = async () => {
        await ev(`document.querySelector('#ir-host .ir-more').click(); true`);
        await waitFor(`document.querySelector('#ir-host .ir-more')?.getAttribute('aria-expanded') === 'true'`, 'the More menu is open');
    };
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD }); await Emulation.setFocusEmulationEnabled({ enabled: true });
        await Emulation.setDeviceMetricsOverride({ width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
        await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev);

        console.log('1. a chosen non-first action keeps the keyboard across a whole-list redraw, and Enter runs it');
        assert.equal(await ev(BUILD), true);
        await openMore();
        await ev(`[...document.querySelectorAll('#ir-host [role=menuitem]')].find(b => b.textContent.trim().startsWith('Beta')).focus(); true`);
        assert.match(await ev(ACTIVE), /^Beta/, 'Beta has the keyboard');
        await ev(`window.__irRedraw.draw(['Alpha', 'Beta', 'Gamma']); true`);
        await waitFor(`document.querySelector('#ir-host .ir-more')?.getAttribute('aria-expanded') === 'true'`, 'the menu is open again on the new row');
        await waitFor(`/^Beta/.test(${ACTIVE})`, 'the keyboard is on Beta, not the first item: ' + await ev(ACTIVE));
        await key('Enter'); await waitFor(`window.__ran.length > 0`, 'Enter ran an action');
        assert.deepEqual(await ev(`window.__ran`), ['Beta'], 'Enter runs the action that had the keyboard');

        console.log('2. the chosen action is gone after the redraw: the keyboard goes to the toggle, never to another action');
        assert.equal(await ev(BUILD), true);
        await openMore();
        await ev(`[...document.querySelectorAll('#ir-host [role=menuitem]')].find(b => b.textContent.trim().startsWith('Beta')).focus(); true`);
        await ev(`window.__irRedraw.draw(['Alpha', 'Gamma']); true`);
        await waitFor(`document.querySelector('#ir-host .ir-more')?.getAttribute('aria-expanded') === 'true'`, 'the menu is open again');
        await waitFor(`document.activeElement === document.querySelector('#ir-host .ir-more')`, 'the keyboard is on the toggle: ' + await ev(ACTIVE));

        console.log('3. the keyboard was outside the menu: the redraw does not take it');
        assert.equal(await ev(BUILD), true);
        await openMore();
        await ev(`document.getElementById('outside').focus(); true`);
        await ev(`window.__irRedraw.draw(['Alpha', 'Beta', 'Gamma']); true`);
        await waitFor(`document.querySelector('#ir-host .ir-more')?.getAttribute('aria-expanded') === 'true'`, 'the menu is open again');
        assert.equal(await ev(ACTIVE), 'outside', 'the control that had the keyboard keeps it');
        console.log('PASS inbox_row menu redraw: the menu reopens on the new list with the keyboard where it was');
    } finally { await client.close(); }
})().catch(e => { console.error(e); process.exit(1); });
