// #27438. Time the first visible bubble on a cold send, with the busy agent's
// HTTP reply held until the test has inspected the composer and transcript.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const { coralReady, framesJs } = require('./helpers/wait');
const { BASE } = require('./test_base');

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install, select } = await connect();
    const failures = [];
    try {
        await Page.enable();
        await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        for (const width of [1280, 390]) {
            await Emulation.setDeviceMetricsOverride({width, height: 844, deviceScaleFactor: 1, mobile: width === 390});
            await Page.navigate({url: BASE + '/'}); await Page.loadEventFired(); await install();
            await coralReady(ev, 'startup', 'liveList', 'liveListLoaded', 'settings');
            await ev(`(() => {
                localStorage.setItem('coral-live-view-mode', 'chat');
                const entry = __m.entry.bind(__m), original = window.fetch;
                __m.entry = a => ({...entry(a), working:true});
                __m.add('busy-${width}', 'B', 30, {sleeping:false});
                window.posts = 0;
                window.fetch = (u,o) => String(u).includes('/busy-${width}/send') ? new Promise(resolve => {
                    window.beforePost = { reads: window.paneReads, draft: document.getElementById('command-input').value };
                    window.posts++;
                    window.respond = ok => resolve(ok ? Response.json({ok:true}) :
                        Response.json({code:'agent_busy',not_sent:true,error:'Try again.'},{status:409}));
                }) : original(u,o);
                return true;
            })()`);
            await select('busy-' + width);
            await waitFor('__rendered().length === 30', 'busy transcript');
            await ev(framesJs(5));
            assert.ok(await ev("T.state.liveSessions.find(s => s.session_id === T.state.currentSession.session_id)?.working"), 'mock agent is busy');
            for (const outcome of ['refused', 'newer', 'accepted']) {
                const text = 'Check the build ' + outcome;
                const first = await ev(`(async () => {
                    const input = document.getElementById('command-input'), pane = document.getElementById('live-history-messages');
                    window.typeDraft = value => { input.value = value; input.dispatchEvent(new Event('input',{bubbles:true})); };
                    typeDraft('${text}');
                    window.respond = null;
                    // Dispatch before the input setter resizes the box or the send pins the transcript (#27470).
                    window.paneReads = 0;
                    const height = Object.getOwnPropertyDescriptor(Element.prototype, 'scrollHeight').get;
                    Object.defineProperty(pane, 'scrollHeight', { configurable: true, get() {
                        if (!window.respond) window.paneReads++;
                        return height.call(this);
                    }});
                    const start = performance.now();
                    window.sending = window.sendCommand();
                    await new Promise(resolve => {
                        const observer = new MutationObserver(() => {
                            if (pane.querySelector('.pending-sending .chat-bubble')) { observer.disconnect(); resolve(); }
                        });
                        observer.observe(pane,{childList:true,subtree:true});
                        setTimeout(() => { observer.disconnect(); resolve(); }, 110); // bounded observation of a missing bubble
                    });
                    const b = pane.querySelector('.pending-sending .chat-bubble'), r = b?.getBoundingClientRect(), box = pane.getBoundingClientRect();
                    return {ms:performance.now()-start, visible:!!r && r.width>0 && r.bottom>box.top && r.top<box.bottom,
                        text:b?.textContent, draft:input.value, status:document.getElementById('chat-send-status').textContent};
                })()`);
                console.log(width, outcome, JSON.stringify(first));
                if (process.env.CORAL_SCREENSHOT_DIR) require('node:fs').appendFileSync(process.env.CORAL_SCREENSHOT_DIR + '/send-times.txt', width + ' ' + outcome + ' ' + first.ms + ' ms\n');
                if (!first.visible || first.ms > 100 || first.draft || !first.text?.includes(text) || first.status !== 'Sending message') failures.push({width,outcome,first});
                await waitFor('!!window.respond', 'send posted');
                const beforePost = await ev(`(() => { delete document.getElementById('live-history-messages').scrollHeight; return window.beforePost; })()`);
                if (beforePost.reads || beforePost.draft !== text) failures.push({width, outcome, beforePost});
                // #27451. A second Enter explains the wait. Repeated attempts
                // keep a single notice and never queue or send the next draft.
                const notices = () => ev(`[...document.querySelectorAll('.toast-message')].filter(n =>
                    n.getClientRects().length && n.textContent.includes('Previous message still sending')).length`);
                if (outcome === 'newer') {
                    await ev("typeDraft('New words'); document.getElementById('command-input').focus(); true");
                    await client.Input.dispatchKeyEvent({ type:'keyDown', key:'Enter', code:'Enter', windowsVirtualKeyCode:13 });
                    await client.Input.dispatchKeyEvent({ type:'keyUp', key:'Enter', code:'Enter', windowsVirtualKeyCode:13 });
                    await ev(framesJs(3));
                    const enter = await notices();
                    await ev("document.querySelector('#command-pane .btn-send').click(); true");
                    await ev(framesJs(3));
                    const click = await notices();
                    if (enter !== 1 || click !== 1) failures.push({ width, enter, click });
                    assert.equal(await ev('posts'), 2, 'only the original send reached the agent');
                    assert.equal(await ev("document.getElementById('command-input').value"), 'New words');
                }
                await ev(`respond(${outcome === 'accepted'}); sending.then(() => true)`);
                await ev(framesJs(3));
                assert.equal(await notices(), 0, 'wait notice clears when the send settles');
                assert.equal(await ev("document.getElementById('command-input').value"), outcome === 'newer' ? 'New words' : outcome === 'accepted' ? '' : text);
                assert.equal(await ev("document.querySelectorAll('#live-history-messages .pending-sending').length"), 0);
                assert.equal(await ev("document.querySelectorAll('#live-history-messages .pending-messages .chat-bubble').length"), outcome === 'accepted' ? 1 : 0);
            }
        }
        assert.deepEqual(failures, [], 'Busy sends post before layout, show Sending, clear within 100 ms and explain a second attempt');
    } finally { await client.close(); }
})().catch(e => { console.error(e); process.exitCode = 1; });
