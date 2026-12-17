// The chat of an agent that was quiet shows what it says next at once (task #27521, walk #27508 finding 3): the read backs off to 10 s while nothing changes, so the agent's row has to bring it back to
// every second, when the agent has written something (its age drops) and for as long as it works. The agent and its transcript are agent_view_harness.js's in-page mock; the feed is driven by hand.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;

(async () => {
    const { Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        await Emulation.setDeviceMetricsOverride({ width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
        await Page.navigate({ url: BASE }); await Page.loadEventFired(); await install();
        await ev(`localStorage.setItem('coral-live-view-mode', 'chat'); window.__m.add('late', 'L', 4, { sleeping: false }); window.selectLiveSession('late', 'claude', 'late-id', 'local')`);
        await waitFor(`window.__rendered().length === 4`, 'the chat');
        const row = patch => ev(`(T.ws.handleCoralMessage({ type: 'coral_diff', changed: [{ ...window.__m.entry(window.__m.agents['late-id']), ...${JSON.stringify(patch)} }] }), true)`);
        const say = i => ev(`(window.__m.agents['late-id'].msgs.push({ type: 'assistant', text: 'L${i} lorem said later' }), true)`);
        // True at a read that came after 3.5 s without one: the poll is backed off, and its next read is 8 s away
        const backedOff = `(() => { const n = window.__m.requests.filter(r => r.kind === 'chat').length, now = performance.now(); if (n === window.__n) return false; const gap = now - window.__at; window.__n = n; window.__at = now; return gap > 3500; })()`;

        await row({ staleness_seconds: 40 });
        await waitFor(backedOff, 'the quiet chat to back off', 30000);
        await say(4); await row({ staleness_seconds: 0 });
        await waitFor(`window.__rendered().includes('L4')`, 'what the quiet agent said, within 3 s of its row saying it wrote', 3000);

        await waitFor(backedOff, 'the chat to back off again', 30000);
        await row({ working: true, staleness_seconds: 0 });
        const from = await ev(`window.__m.requests.filter(r => r.kind === 'chat').length`);
        await waitFor(`window.__m.requests.filter(r => r.kind === 'chat').length >= ${from} + 6`, 'a working agent\'s chat read every second (6 reads)', 9000);
        console.log('PASS chat_late_output');
    } catch (e) { console.error(e); process.exitCode = 1; }
    process.exit(process.exitCode || 0);
})();
