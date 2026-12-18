// #27480. The busy agent's first Enter should not have to fetch send_acceptance.js.
// Check readiness rather than a machine-dependent time limit. Hold the POST to
// prove that the new bubble is in view before the agent can answer.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const { coralReady, framesJs } = require('./helpers/wait');
const { BASE } = require('./test_base');

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install, select } = await connect();
    const ready = "import((window.__coralStatic || '/static/') + 'import_once.js').then(m => !!m.loadedModule('./send_acceptance.js'))";
    const cold = [];
    try {
        await Page.enable();
        await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        for (const width of [390, 1280]) {
            await Emulation.setDeviceMetricsOverride({ width, height: 844, deviceScaleFactor: 1, mobile: width === 390 });
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install();
            await coralReady(ev, 'startup', 'liveList', 'liveListLoaded', 'settings');
            const name = 'pending-' + width;
            await ev(`(() => {
                localStorage.setItem('coral-live-view-mode', 'chat');
                const entry = __m.entry.bind(__m), original = window.fetch;
                __m.entry = a => ({ ...entry(a), working: true });
                __m.add('${name}', 'B', 520, { sleeping: false });
                window.fetch = (url, options) => {
                    if (String(url).includes('/${name}/send')) return new Promise(resolve => {
                        window.accept = () => resolve(Response.json({ ok: true }));
                    });
                    if (String(url).includes('/${name}/chat?')) url = String(url).replace(/limit=[0-9]+/, 'limit=520');
                    return original(url, options);
                };
                return true;
            })()`);
            await select(name);
            await waitFor('__rendered().length === 520', 'long transcript', 15000);
            await ev("document.getElementById('command-input').focus(); true");
            await client.Input.insertText({ text: 'Check the release' });
            try { await waitFor(ready, 'send module before Enter', 3000); }
            catch (e) { cold.push([width, e.message]); }
            const enter = { key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 };
            await client.Input.dispatchKeyEvent({ ...enter, type: 'rawKeyDown' });
            await client.Input.dispatchKeyEvent({ ...enter, type: 'keyUp' });
            await waitFor('!!window.accept', 'agent send');
            await ev(framesJs(2));
            assert.ok(await ev(`(() => {
                const pane = document.getElementById('live-history-messages');
                const bubble = pane.querySelector('.pending-sending .chat-bubble');
                const r = bubble?.getBoundingClientRect(), box = pane.getBoundingClientRect();
                return bubble?.textContent.includes('Check the release') && r.height > 0 &&
                    r.top >= box.top && r.bottom <= box.bottom + 1 && !document.getElementById('command-input').value;
            })()`), `${width}: the first send is visible while the response is held`);
            await ev('accept(); true');
            await waitFor("!!document.querySelector('.pending-queued .chat-bubble')", 'busy agent queued the message');
        }
        assert.deepEqual(cold, [], 'the busy composer is ready before the first Enter');
    } finally { await client.close(); }
})().catch(e => { console.error(e); process.exitCode = 1; });
