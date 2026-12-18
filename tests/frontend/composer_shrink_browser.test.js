// #27426. Exercise both orders of scroll and resize delivery on a real chat.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const { coralReady, framesJs } = require('./helpers/wait');
const { BASE } = require('./test_base');

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install, select } = await connect();
    try {
        await Page.enable();
        await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        await Emulation.setDeviceMetricsOverride({ width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
        await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev, 'startup', 'liveList', 'liveListLoaded', 'settings');
        await ev(`localStorage.setItem('coral-live-view-mode', 'chat'); __m.add('shrink', 'A', 80, { sleeping: false }); true`);
        await select('shrink');
        await ev(`import((window.__coralStatic || '/static/') + 'keep_gap.js').then(() => true)`);
        await waitFor(`(() => {
            const pane = document.getElementById('live-history-messages');
            return !!pane._keepGap && pane.clientHeight > 0 && pane.scrollHeight > pane.clientHeight + 200;
        })()`, 'scrollable chat');
        const result = await ev(`(async () => {
            const { sendCommand } = await import((window.__coralStatic || '/static/') + 'controls.js');
            const pane = document.getElementById('live-history-messages'), box = document.getElementById('command-input');
            // Keep the jump button's lane out of the composer height measurement.
            pane.style.setProperty('margin-bottom', '0', 'important');
            const frames = () => ${framesJs(4, 1500)};
            const gap = () => Math.round(pane.scrollHeight - pane.clientHeight - pane.scrollTop);
            const draft = value => { box.value = value; box.dispatchEvent(new Event('input', { bubbles: true })); };
            const read = async () => {
                draft('A long paragraph to grow the composer. '.repeat(80));
                await frames();
                __qaState.autoScroll = false;
                pane.scrollTop = pane.scrollHeight - pane.clientHeight - 120;
                await frames();
                if (gap() !== 120) throw Error('initial gap ' + gap());
            };
            await read();
            draft('');
            const clamped = gap();
            pane.dispatchEvent(new Event('scroll'));
            await frames();
            const reader = gap();

            await read();
            __qaState.currentSession.waiting_for_input = true;
            const original = window.fetch;
            let posted = false;
            window.fetch = (url, options) => {
                if (!String(url).includes('/shrink/send')) return original(url, options);
                posted = true;
                return new Promise(() => {});
            };
            // A frame callback runs after scroll delivery but before ResizeObserver.
            // Queue the shrink in that same frame, with the agent response held.
            await new Promise(resolve => requestAnimationFrame(() => { // raf-ok: the shrink must queue inside the frame that runs before ResizeObserver; that ordering is what this case tests
                sendCommand();
                queueMicrotask(() => { draft(''); resolve(); });
            })); // raf-ok: exercise scroll delivery after resize
            await frames();
            return { clamped, reader, posted, sent: gap() };
        })()`);
        assert.deepEqual(result, { clamped: 0, reader: 120, posted: true, sent: 0 });
    } finally { await client.close(); }
})().catch(e => { console.error(e); process.exitCode = 1; });
