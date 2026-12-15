// A message another screen sent (a tab, the phone, Needs you) is added to an open chat as a pending bubble without moving a reader who has scrolled up (task #26662).
// It used to snap every open chat to the bottom, 1,500 px and more at 1280: syncSendsFromRow called addPendingMessage, which always set scrollTop to the end.
// (The page's own scroll handler sets state.autoScroll from where the reader is; the test sets it the same way, as its box is not the page's scroller.)
// A send made in this chat's own box scrolls to the bottom only when the reader was already there. Run against an isolated dev server, at 1280 and 390.
const { connect } = require('./agent_view_harness');

(async () => {
    const { client, Page, Emulation, ev, waitFor } = await connect();
    const check = (label, ok, detail) => { console.log(`[${ok ? 'PASS' : 'FAIL'}] ${label}${detail !== undefined ? ' — ' + detail : ''}`); if (!ok) process.exitCode = 1; };
    try {
        await Page.enable();
        const S = `(window.__coralStatic || '/static/')`;
        let n = 0;
        for (const [label, width, height, mobile] of [['1280', 1280, 900, false], ['390', 390, 844, true]]) {
            console.log(`${label} wide`);
            await Emulation.setDeviceMetricsOverride({ width, height, deviceScaleFactor: 1, mobile });
            await Page.navigate({ url: process.env.CORAL_TEST_URL + '/' }); await Page.loadEventFired();
            await waitFor(`!!window.__coralReady`, 'the page');
            await ev(`(async () => { window.__pm = await import(${S} + 'pending_messages.js'); const st = await import(${S} + 'state.js'); window.__state = st.state; return true; })()`);
            // a long chat: 60 blocks, in a box 400 px high that scrolls, with the id the open chat has
            const chat = async () => {
                const sid = `elsewhere-${label}-${++n}`;
                await ev(`(() => { document.getElementById('live-history-messages')?.remove(); const box = document.createElement('div'); box.id = 'live-history-messages'; box.className = 'chat-messages chat-prose';
                    box.style.cssText = 'position:fixed;top:0;left:0;width:300px;height:400px;overflow:auto;z-index:99999;background:#fff';
                    for (let i = 0; i < 60; i++) { const d = document.createElement('div'); d.style.height = '80px'; d.textContent = 'line ' + i; box.appendChild(d); }
                    document.body.appendChild(box); window.__state.currentSession = { session_id: ${JSON.stringify(sid)}, status: 'idle' }; return true; })()`);
                return sid;
            };
            const top = () => ev(`document.getElementById('live-history-messages').scrollTop`);
            const gap = () => ev(`(() => { const b = document.getElementById('live-history-messages'); return Math.round(b.scrollHeight - b.scrollTop - b.clientHeight); })()`);
            const pendingCount = () => ev(`document.querySelectorAll('#live-history-messages .chat-bubble.pending').length`);

            let sid = await chat();
            await ev(`document.getElementById('live-history-messages').scrollTop = 1500; window.__state.autoScroll = false; true`);
            const before = await top();
            check('the reader is scrolled up 1,500 px in a long chat', before === 1500 && (await gap()) > 1000, `scrollTop ${before}`);
            await ev(`window.__pm.syncSendsFromRow({ session_id: ${JSON.stringify(sid)}, pending_sends: [{ id: 'p1', text: 'sent from the phone', at: new Date(Date.now() - 500).toISOString() }] }); true`);
            check('a send from another screen is shown as a pending bubble', (await pendingCount()) === 1, `bubbles ${await pendingCount()}`);
            check('and the reader has not moved', (await top()) === before, `scrollTop ${await top()} (was ${before})`);

            sid = await chat();
            await ev(`document.getElementById('live-history-messages').scrollTop = 1500; window.__state.autoScroll = false; true`);
            await ev(`window.__pm.addPendingMessage(${JSON.stringify(sid)}, 'typed in this box', Date.now(), { sending: true }); true`);
            check('a send from this chat\'s own box while the reader is scrolled up leaves them where they are', (await top()) === 1500, `scrollTop ${await top()}`);

            sid = await chat();
            await ev(`(() => { const b = document.getElementById('live-history-messages'); b.scrollTop = b.scrollHeight; window.__state.autoScroll = true; return true; })()`);
            check('the reader is at the bottom', (await gap()) <= 1, `gap ${await gap()}`);
            await ev(`window.__pm.addPendingMessage(${JSON.stringify(sid)}, 'typed in this box', Date.now(), { sending: true }); true`);
            check('a send from this chat\'s own box at the bottom keeps the chat at the bottom', (await gap()) <= 1 && (await pendingCount()) === 1, `gap ${await gap()}, bubbles ${await pendingCount()}`);
        }
    } finally { try { await client.close(); } catch (_) {} }
})().catch(e => { console.error(e); process.exit(1); });
