// #25749 (the Operator, in the Mac app): 'When the text input box is too long, it starts to expand up and covers the agent output. I can scroll down so that it doesn't
// overlap, but the moment I start typing, it immediately scrolls to it being covered up again.' The box is sized by collapsing it to 0 px for a moment and reading its
// scrollHeight (command_autosize.js); for that moment the chat above it is taller, its scroll position is clamped to it, and WebKit (the Mac app's engine), which has
// no scroll anchoring on a scrolling box, keeps it there: with a tall box every key left the newest lines under the box. Chrome's scroll anchoring put the chat back,
// so this suite turns it off on the chat (overflow-anchor: none), as WebKit is. Measured in WebKit itself (Playwright, a page of the same shape): the newest line was
// 316 px under the bottom of the chat after one key with a full box. The box is now measured on a hidden copy of itself, so it never changes size to be measured.
// At 1280 and 390, in the chat: a box grown to its cap ends above the newest message; a key typed at the bottom keeps the newest message in view; a key typed while
// scrolled up to read does not move the reading position.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;
const { framesJs } = require('./helpers/wait');

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const C = `document.getElementById('live-history-messages')`;
    const frames = framesJs(3); // bounded: a hidden page falls back to a timeout
    const problems = [];
    const dist = () => ev(`Math.round(${C}.scrollHeight - ${C}.scrollTop - ${C}.clientHeight)`);
    // The newest message's bottom against the box's top (negative: the box covers it), with the chat at the bottom.
    const gapUnder = () => ev(`(() => { const c = ${C}, last = [...c.querySelectorAll('*')].filter(e => e.getClientRects().length && e.children.length === 0).pop(), i = document.getElementById('command-input'); return Math.round(i.getBoundingClientRect().top - Math.min(last.getBoundingClientRect().bottom, c.getBoundingClientRect().bottom)); })()`);
    const key = async () => { await client.Input.insertText({ text: 'x' }); await ev(frames); };
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        for (const [w, h, mobile] of [[1280, 900, false], [1280, 560, false], [390, 844, true]]) {
            const at = `${w}x${h}: `;
            await Emulation.setDeviceMetricsOverride({ width: w, height: h, deviceScaleFactor: 1, mobile }); await Emulation.setTouchEmulationEnabled({ enabled: mobile });
            await Page.navigate({ url: BASE }); await Page.loadEventFired(); await install();
            // The jump-to-latest button's lane (a 56 px margin under the chat while it shows, #16739) comes and goes with the scroll position; it is not the box (composer_keeps_output turns it off too).
            // WebKit: no scroll anchoring on the chat (the Mac app's engine; Chrome's anchoring hid the bug).
            await ev(`(() => { const st = document.createElement('style'); st.textContent = '#live-history-messages { margin-bottom: 0 !important; overflow-anchor: none !important; }'; document.head.append(st); return true; })()`);
            await ev(`localStorage.clear(); localStorage.setItem('coral-live-view-mode', 'chat'); window.__m.add('tall', 'tall', 150, { sleeping: false }); true`);
            await ev(`window.selectLiveSession('tall', 'claude', 'tall-id', 'local'); true`);
            await waitFor(`${C}.scrollHeight > ${C}.clientHeight * 3 && ${C}.scrollHeight - ${C}.scrollTop - ${C}.clientHeight < 50`, at + 'the chat at the bottom', 8000);
            // grow the box to its cap: forty lines, typed
            await ev(`document.getElementById('command-input').focus(); true`);
            await client.Input.insertText({ text: Array.from({ length: 40 }, (_, k) => 'line ' + k + ' of a long prompt').join('\n') });
            await ev(frames);
            const capped = await ev(`(() => { const i = document.getElementById('command-input'); return { box: Math.round(i.offsetHeight), scrolls: i.scrollHeight > i.clientHeight + 1 }; })()`);
            if (!capped.scrolls) problems.push(`${at}the box did not reach its cap with forty lines: ${JSON.stringify(capped)}`);
            await ev(`${C}.scrollTop = ${C}.scrollHeight; true`); await ev(frames); // the scroll handlers run
            const d0 = await dist(), g0 = await gapUnder();
            if (d0 > 2) problems.push(`${at}scrolled to the bottom with a full box: ${d0} px short of it`);
            if (g0 < -1) problems.push(`${at}a full box covers the newest message by ${-g0} px`);
            for (let k = 0; k < 3; k++) await key();
            const d1 = await dist(), g1 = await gapUnder();
            if (d1 > 2) problems.push(`${at}three keys typed at the bottom with a full box: the newest output is ${d1} px under the box`);
            if (g1 < -1) problems.push(`${at}after three keys the box covers the newest message by ${-g1} px`);
            // scrolled up to read: typing does not move the reading position
            await ev(`${C}.scrollTop = ${C}.scrollHeight - ${C}.clientHeight - 300; true`); await ev(frames); // the scroll handlers run
            const up = await dist(); for (let k = 0; k < 3; k++) await key(); const up2 = await dist();
            if (Math.abs(up2 - up) > 2) problems.push(`${at}scrolled up to read, three keys typed: the reading position moved from ${up} to ${up2} px above the bottom`);
        }
    } finally { await client.close(); }
    assert.deepEqual(problems, [], 'a tall message box never covers the newest output, and typing never moves the chat:\n  ' + problems.join('\n  '));
    console.log('PASS a full message box ends above the newest output, and typing keeps it there (and keeps a reading position) at 1280 and 390');
})().catch(e => { console.error(e); process.exit(1); });
