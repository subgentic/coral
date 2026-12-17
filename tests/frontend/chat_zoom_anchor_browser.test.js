// Chat reflows for browser zoom, the native app's page zoom and Settings > Text size (#27268).
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const { BASE } = require('./test_base');
const { coralReady, framesJs } = require('./helpers/wait');

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install, select } = await connect();
    const failures = [];
    try {
        await Page.enable();
        await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        for (const width of [1280, 390]) {
            // Geometry measured at Chrome's 100% and 110% zoom. Avoid changing a shared browser preference.
            const zoom = scale => Emulation.setDeviceMetricsOverride({
                width: Math.round(width / scale), height: Math.round(900 / scale), deviceScaleFactor: scale, mobile: false,
            });
            await zoom(1);
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install();
            await coralReady(ev, 'startup', 'liveList', 'liveListLoaded', 'settings');
            await ev("window.__m.add('zoom','Z',30,{sleeping:false}).msgs.forEach(m => { if (m.text) m.text = m.text.repeat(6); }); true");
            await select('zoom');
            await waitFor("window.__rendered().length === 30", 'chat');
            await ev(`window.chat = document.getElementById('live-history-messages');
                window.y = el => el.getBoundingClientRect().top - chat.getBoundingClientRect().top;
                window.gap = () => chat.scrollHeight - chat.clientHeight - chat.scrollTop;
                true`);
            await ev(framesJs(18));
            for (const bottom of [true, false]) {
                await ev(`chat.scrollTop = chat.scrollHeight - chat.clientHeight - ${bottom ? 0 : 900}; true`);
                await waitFor(`T.state.autoScroll === ${bottom}`, 'pin state');
                await ev(framesJs(4));
                await ev(`window.anchor = [...chat.querySelectorAll('.chat-bubble')].find(el => y(el) + el.offsetHeight > 0);
                    window.before = y(anchor); true`);
                for (const step of ['zoom in', 'zoom out', 'bigger', 'smaller']) {
                    if (step.startsWith('zoom')) await zoom(step === 'zoom in' ? 1.1 : 1);
                    else await ev(`window.__coralTextSize.step(${step === 'bigger' ? 1 : -1}); true`);
                    await ev(framesJs(20));
                    const delta = await ev(bottom ? 'gap()' : 'y(anchor) - before');
                    if (Math.abs(delta) > 2 || !await ev(`T.state.autoScroll === ${bottom}`)) failures.push({ width, bottom, step, delta });
                }
            }
            // #27341. Put a long answer across the top edge in the middle of the chat.
            await ev(`window.mid = chat.querySelectorAll('.chat-bubble')[15];
                chat.scrollTop += y(mid) + 44; window.rootSize = document.documentElement.style.fontSize; true`);
            await ev(framesJs(6));
            await ev('window.startY = y(mid); true');
            assert.ok(Math.abs(await ev('startY') + 44) < 2, 'middle answer cuts the top edge');
            for (const scale of [1.5, 1, 2, 1, 'double', 'reset']) {
                if (typeof scale === 'number') await zoom(scale);
                else await ev(`document.documentElement.style.fontSize = ${scale === 'double' ? '2 * parseFloat(getComputedStyle(document.documentElement).fontSize) + "px"' : 'rootSize'}; true`);
                await ev(framesJs(12));
                const delta = await ev('y(mid) - startY');
                if (Math.abs(delta) > 2 || await ev('T.state.autoScroll')) failures.push({ width, scale, delta });
            }
            // A picture higher up obtains its intrinsic size after the font reflow.
            await ev(`window.pic = document.createElement('img'); pic.src = 'data:image/svg+xml,<svg xmlns="http://www.w3.org/2000/svg" width="40" height="120"/>';
                chat.querySelectorAll('.chat-bubble')[3].append(pic); pic.decode().then(() => true)`);
            await ev(framesJs(8));
            assert.ok(await ev('pic.offsetHeight > 0'), 'late picture laid out');
            const late = await ev('y(mid) - startY');
            if (Math.abs(late) > 2) failures.push({ width, late });
        }
        assert.deepEqual(failures, [], 'zoom drift in px ' + JSON.stringify(failures));
    } finally { await client.close(); }
})().catch(e => { console.error(e); process.exitCode = 1; });
