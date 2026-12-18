// #27805 (the Operator: flicker after a paste): a picture pasted into the agent chat's box. The tray appears with the picture uploading; when the upload ends the chip is as tall as it was, so the
// tray and the chat do not move a second time. At 1280 and 390 px, chat pinned to the bottom, a real clipboard paste event.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const { coralReady } = require('./helpers/wait');

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install, select } = await connect();
    const problems = [];
    const C = `document.getElementById('live-history-messages')`;
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        for (const [w, h, mobile] of [[1280, 800, false], [390, 844, true]]) {
            const at = `${w} px: `;
            await Emulation.setDeviceMetricsOverride({ width: w, height: h, deviceScaleFactor: 1, mobile }); await Emulation.setTouchEmulationEnabled({ enabled: mobile });
            await Page.navigate({ url: process.env.CORAL_TEST_URL + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev);
            await ev("localStorage.setItem('coral-live-view-mode', 'chat'); window.__m.add('cl-a', 'A', 30, { sleeping: false }); true");
            await select('cl-a'); await waitFor('window.__rendered().length > 0', 'conversation');
            // hold the upload so the uploading chip can be measured, then let it end
            await ev(`window.__release = null; const real = window.fetch; window.fetch = (u, o) => String(u).includes('/api/upload') ? new Promise(r => { window.__release = () => r(new Response(JSON.stringify({ path: '/tmp/pic.png', filename: 'pic.png', artifact: { uri: 'coral://artifacts/' + '0'.repeat(64) } }), { status: 200, headers: { 'Content-Type': 'application/json' } })); }) : real(u, o); true`);
            await ev(`(() => { const sc = ${C}; sc.scrollTop = sc.scrollHeight; document.getElementById('command-input').focus(); return true; })()`);
            await ev(`(async () => { const c = document.createElement('canvas'); c.width = 8; c.height = 8; c.getContext('2d').fillRect(0, 0, 8, 8); const blob = await new Promise(r => c.toBlob(r, 'image/png')); const dt = new DataTransfer(); dt.items.add(new File([blob], 'pic.png', { type: 'image/png' })); document.getElementById('command-input').dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true })); return true; })()`);
            await waitFor(`!!document.querySelector('#image-attachments .ac-thumb-uploading') && !!window.__release`, at + 'the picture uploading', 10000);
            const probe = () => ev(`(() => { const t = document.getElementById('image-attachments'), last = [...${C}.children].filter(e => e.getClientRects().length).pop(); return { tray: Math.round(t.getBoundingClientRect().height), msg: Math.round(last.getBoundingClientRect().bottom), card: document.querySelector('#image-attachments .ac-thumb')?.className }; })()`);
            const up = await probe();
            await ev('window.__release(); true');
            await waitFor(`!!document.querySelector('#image-attachments .ac-thumb-ready')`, at + 'the picture ready', 10000);
            const done = await probe();
            if (Math.abs(done.tray - up.tray) > 1) problems.push(`${at}the tray is ${up.tray} px uploading and ${done.tray} px when the upload ends`);
            if (Math.abs(done.msg - up.msg) > 1) problems.push(`${at}the chat moved ${done.msg - up.msg} px when the upload ended`);
        }
    } finally { await client.close(); }
    assert.deepEqual(problems, [], 'a picture paste steady:\n  ' + problems.join('\n  '));
    console.log('PASS the chip is as tall uploading as ready: nothing moves when the upload ends');
})().catch(e => { console.error(e); process.exit(1); });
