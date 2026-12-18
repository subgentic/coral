// A message queued behind a turn stops saying "Waiting for the agent to finish" once the agent has stopped without taking it (task #27521, walk #27508 finding 7): Escape in the agent's terminal puts the queued
// text back in its box, so nothing more is coming and no transcript entry ever settles the bubble. One the agent takes (it goes back to work) stays as it is. The agent is agent_view_harness.js's mock. 1280 px.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;

(async () => {
    const { Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const S = `(window.__coralStatic || '/static/')`;
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        await Emulation.setDeviceMetricsOverride({ width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
        await Page.navigate({ url: BASE }); await Page.loadEventFired(); await install();
        await ev(`localStorage.setItem('coral-live-view-mode', 'chat'); window.__m.add('qd', 'Q', 4, { sleeping: false }); window.selectLiveSession('qd', 'claude', 'qd-id', 'local')`);
        await waitFor(`window.__rendered().length === 4`, 'the chat');
        const work = on => ev(`(T.ws.handleCoralMessage({ type: 'coral_diff', changed: [{ ...window.__m.entry(window.__m.agents['qd-id']), working: ${on}, status: '${on ? 'working' : 'idle'}' }] }), true)`);
        const label = () => ev(`[...document.querySelectorAll('#live-history-messages .pending-messages .pending-label')].map(e => e.textContent)`);
        await work(true);
        await ev(`(async () => { const m = await import(${S} + 'pending_messages.js'); const at = Date.now(); m.addPendingMessage('qd-id', 'and then this', at, { sending: true }); m.confirmPendingMessage('qd-id', at); return true; })()`);
        await waitFor(`!!document.querySelector('#live-history-messages .pending-queued .pending-label')`, 'the queued bubble');
        assert.deepEqual(await label(), ['Waiting for the agent to finish']);
        // between two turns: idle for a moment and back to work, the message is still waited for
        // the 5 s a stopped agent is given, watched: armed when it stops, taken back when it is at work again
        await ev(`(() => { const set = window.setTimeout, clear = window.clearTimeout, armed = window.__stopped = new Set(); window.__armed = 0;
            window.setTimeout = (f, ms, ...a) => { const id = set(f, ms, ...a); if (ms === 5000 && /queued/.test(String(f))) { armed.add(id); window.__armed++; } return id; };
            window.clearTimeout = id => { armed.delete(id); clear(id); }; return true; })()`);
        await work(false);
        await waitFor(`window.__stopped.size === 1`, 'the stopped agent\'s 5 s to start');
        await work(true);
        await waitFor(`window.__stopped.size === 0`, 'the 5 s taken back once it works again');
        assert.deepEqual(await label(), ['Waiting for the agent to finish'], 'an agent back at work still has it waiting');
        await work(false);
        await waitFor(`!!document.querySelector('#live-history-messages .pending-unconfirmed .pending-label') && !document.querySelector('#live-history-messages .pending-queued')`, 'the bubble to stop waiting', 9000);
        assert.deepEqual(await label(), ['Sent, not confirmed']);
        console.log('PASS pending_queued_after_stop');
    } catch (e) { console.error(e); process.exitCode = 1; }
    process.exit(process.exitCode || 0);
})();
