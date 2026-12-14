// Task #26580 (goal #425): a key that does nothing is silent. The native app swallows the system beep for such a key (cmd/coral-app, silence_keys.go); the page's own side is this test: a key
// nothing is bound to, pressed on the page, on an agent row and after G, shows no toast, no dialog, no hint and no live-region text. Drives Chrome over CDP through agent_view_harness.js.
const { connect } = require('./agent_view_harness');
const { coralReady } = require('./helpers/wait');
const { showTasksTab } = require('./helpers/tasks_tab.js');
const BASE = require('./test_base').BASE;

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const { Input } = client;
    const problems = [];
    const check = (ok, msg) => { if (!ok) problems.push(msg); };
    const CODE = { ' ': 'Space', Backspace: 'Backspace', F9: 'F9', Delete: 'Delete', PageDown: 'PageDown' };
    const VK = { Backspace: 8, F9: 120, Delete: 46, PageDown: 34, ' ': 32 };
    const settle = ms => new Promise(r => setTimeout(r, ms)); // sleep-ok: the test asserts that nothing appears, so there is no condition to wait for; the pause lets a late toast show
    const key = async k => {
        const text = k.length === 1 ? k : undefined, code = CODE[k] || (/^[a-z]$/.test(k) ? 'Key' + k.toUpperCase() : 'Digit' + k);
        await Input.dispatchKeyEvent({ type: text ? 'keyDown' : 'rawKeyDown', key: k, code, windowsVirtualKeyCode: VK[k] || k.toUpperCase().charCodeAt(0), text });
        await Input.dispatchKeyEvent({ type: 'keyUp', key: k, code, windowsVirtualKeyCode: VK[k] || k.toUpperCase().charCodeAt(0) });
    };
    // Everything the page could say about a key: toasts, dialogs, the first-use hint, and the text of every live region.
    const said = () => ev(`JSON.stringify({
        toasts: [...document.querySelectorAll('.toast, [role="alert"]')].filter(e => e.getClientRects().length && e.textContent.trim()).map(e => e.textContent.trim()),
        dialogs: [...document.querySelectorAll('.modal-overlay, [role="dialog"]')].filter(e => e.getClientRects().length && getComputedStyle(e).display !== 'none').length,
        hint: !!document.getElementById('kbd-hint'),
        live: [...document.querySelectorAll('[role="status"], [aria-live]')].map(e => e.textContent.trim()).filter(Boolean)
    })`);
    try {
        await Page.enable(); await showTasksTab(Page);
        await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        await Emulation.setDeviceMetricsOverride({ width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
        await Page.navigate({ url: BASE }); await Page.loadEventFired(); await install();
        await ev(`localStorage.setItem('coral-live-view-mode', 'chat'); localStorage.removeItem('coral-kbd-hint'); localStorage.removeItem('coral-letter-keys');
            for (const n of ['qk-a', 'qk-b']) window.__m.add(n, n.slice(-1).toUpperCase(), 3, { sleeping: false });
            window.T.render.renderLiveSessions(window.T.state.liveSessions); true`);
        await waitFor(`document.querySelectorAll('.sidebar .session-group-item[data-name]').length >= 2`, 'the two agents', 8000);
        await ev(`window.selectLiveSession('qk-a', 'claude', 'qk-a-id', 'local'); true`);
        await waitFor(`(window.T.state.currentSession || {}).name === 'qk-a' && !!document.getElementById('command-input') && !document.getElementById('command-input').disabled`, 'qk-a open', 8000);
        const unbound = ['q', 'w', 'y', '1', '9', 'Backspace', 'F9', 'Delete', 'PageDown'];

        console.log('1. On the page, nothing focused');
        await ev(`document.activeElement && document.activeElement.blur(); true`);
        await key('q'); await ev(`document.activeElement && document.activeElement.blur(); true`); // a first letter on the page takes the message box (a bound key): let that and the page's own loading settle
        await settle(1500);
        const before = await said();
        for (const k of unbound) { await key(k); await ev(`document.activeElement && document.activeElement.blur(); true`); }
        await settle(400);
        check(await said() === before, `unbound keys on the page said something: ${await said()} (was ${before})`);

        console.log('2. On an agent row');
        await ev(`document.querySelector('.sidebar .session-group-item[data-name="qk-b"]').focus(); true`);
        await settle(600);
        const row = await said();
        for (const k of ['q', 'y', '1', 'Backspace', 'F9', 'Delete']) await key(k);
        await settle(400);
        check(await said() === row, `unbound keys on a row said something: ${await said()} (was ${row})`);

        console.log('3. G then a key that is not a place');
        await key('g'); await settle(200);
        const afterG = await said();
        await key('y'); await settle(400);
        const s = JSON.parse(await said()), g = JSON.parse(afterG);
        check(s.toasts.length === 0 && s.dialogs === 0 && !s.hint, `G then Y showed something visible: ${JSON.stringify(s)}`);
        check(JSON.stringify(s.live.filter(t => !g.live.includes(t))) === '[]', `G then Y added live text: ${JSON.stringify(s.live)}`);
    } catch (e) { problems.push(e.message); }
    if (problems.length) { console.log('FAIL\n  ' + problems.join('\n  ')); process.exit(1); }
    console.log('PASS');
    process.exit(0);
})();
