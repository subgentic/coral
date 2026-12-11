// Task #25711 (the Operator's photo): in the Mac app the window buttons are drawn over the top-left of the window. The chat's "Ask [A]" tip, put above a selection near the top of a short
// window, was clamped to the window's top-left corner and sat under them. In the Mac app (html.native-macos) the tip now stays below the top bar; in a browser nothing moves.
// Isolated dev server, no live agent (the in-page mock agent of agent_view_harness).
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;
const { coralReady } = require('./helpers/wait');

const MSGS = [
    { type: 'user', key: 'k1', content: 'The nightly backup failed last night. Why, and how do I fix it?', coral_notice: false },
    { type: 'assistant', key: 'k2', text: 'I looked at the log. The disk was not mounted yet, so the job stopped after 3 seconds.', coral_notice: false },
];

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        await Emulation.setDeviceMetricsOverride({ width: 1280, height: 330, deviceScaleFactor: 1, mobile: false });
        await ev(`(() => { try { localStorage.clear(); } catch (e) {} return true; })()`).catch(() => {});
        await Page.navigate({ url: BASE }); await Page.loadEventFired(); await install();
        await coralReady(ev, 'startup', 'liveList', 'settings');
        await ev(`(async () => { localStorage.setItem('coral-live-view-mode', 'chat'); Object.defineProperty(document, 'hidden', { get: () => false });
            if (!window.__m.agents['nn-id']) window.__m.add('nn', 'nn', 0, { sleeping: false });
            window.__m.agents['nn-id'].msgs = ${JSON.stringify(MSGS)}.slice(); await window.selectLiveSession('nn', 'claude', 'nn-id', 'local'); return true; })()`);
        await waitFor(`document.querySelectorAll('#live-history-messages .chat-bubble[data-msg-key]').length >= 2`, 'the chat is drawn', 8000);
                    const select = (k, ph, k2, ph2) => ev(`(() => { const at = (key, ph, end) => { const root = document.querySelector('#live-history-messages [data-msg-key="' + key + '"] .message-text'), w = document.createTreeWalker(root, NodeFilter.SHOW_TEXT), nodes = [];
                    let joined = ''; while (w.nextNode()) { nodes.push([w.currentNode, joined.length]); joined += w.currentNode.nodeValue; }
                    const i = joined.indexOf(ph); if (i < 0) throw new Error('no ' + ph); const pos = end ? i + ph.length : i;
                    for (let j = nodes.length - 1; j >= 0; j--) if (nodes[j][1] <= pos && (end ? pos > nodes[j][1] : true)) return [nodes[j][0], pos - nodes[j][1]]; throw new Error('no node'); };
                const [n, i] = at(${JSON.stringify(k)}, ${JSON.stringify(ph)}, false), [n2, i2] = at(${JSON.stringify(k2 || k)}, ${JSON.stringify(k2 ? ph2 : ph)}, ${k2 ? 'true' : 'true'}), r = document.createRange(); r.setStart(n, i); r.setEnd(n2, i2);
                const s = getSelection(); s.removeAllRanges(); s.addRange(r); document.dispatchEvent(new Event('selectionchange')); document.getElementById('live-history-messages').dispatchEvent(new MouseEvent('mouseup', { bubbles: true })); return true; })()`);
        const tip = () => ev(`(() => { const a = document.querySelector('.chat-note-ask'), b = document.querySelector('.top-bar').getBoundingClientRect(); return a && !a.hidden ? { top: a.getBoundingClientRect().top, left: a.getBoundingClientRect().left, w: a.getBoundingClientRect().width, pos: getComputedStyle(a).position, bar: b.bottom } : null; })()`);
        for (const [tag, native] of [['Mac app', true], ['browser', false]]) {
            await ev(`document.documentElement.classList.toggle('native-macos', ${native}); document.querySelector('.chat-note-ask')?.remove(); window.dispatchEvent(new Event('resize')); true`);
            await ev(`(() => { const m = document.getElementById('live-history-messages'); m.style.minHeight = '2000px'; m.scrollTop = 0; window.scrollTo(0, 0); return true; })()`);
            await select('k2', 'The disk was not mounted yet');
            await waitFor(`!!document.querySelector('.chat-note-ask') && !document.querySelector('.chat-note-ask').hidden`, `${tag}: Ask appears`, 6000);
            const t = await tip();
            if (process.env.SHOT_OLD) await ev(`(() => { const a = document.querySelector('.chat-note-ask'); a.style.left = '-8px'; a.style.top = '8px'; return true; })()`); // the review's before shot: where the old code put the tip (measured: top 8, left -8)
            if (process.env.SHOT_B64) { const shot = await Page.captureScreenshot({ format: 'png' }); console.log('SHOT_' + tag.replace(' ', '_') + ' ' + shot.data); }
            if (native) assert.ok(t.top >= t.bar, `Mac app: the Ask tip (top ${t.top}) stays below the top bar (bottom ${t.bar}), clear of the window buttons`);
            else assert.ok(t.left >= 8, `browser: the tip is on the page (${JSON.stringify(t)})`);
            console.log(tag, JSON.stringify(t));
        }
        if (process.env.SHOT_B64) process.exit(3); // the review shots: a failing exit keeps the output
        console.log('PASS chat_note_ask_native_browser');
    } finally { try { await client.close(); } catch { /* closed */ } }
})().catch(e => { console.error(e); process.exit(1); });
