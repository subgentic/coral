// Task #28199 (the Operator, 2026-12-19: "Ask on mobile causes the chat to jump"): on a phone, selecting words in a reply shows the quote bar (the words and Ask) above
// the message box. Its arrival, Ask and its going must keep the reader's place: the selected reply does not move. 390 px, scrolled to the end of a long chat (where a reply
// is usually selected) and scrolled up into the middle; every frame from the selection to the note box closing is recorded. Isolated dev server, the in-page mock agent.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;
const { coralReady } = require('./helpers/wait');

const MSGS = [];
for (let i = 0; i < 14; i++) {
    MSGS.push({ type: 'user', key: 'u' + i, content: 'Question ' + i + ': what happened with the nightly job?', coral_notice: false });
    MSGS.push({ type: 'assistant', key: 'a' + i, text: 'Reply ' + i + '. I filed the bug as a task for the frontend, at high priority. The comment box grey is the old colour and the fix is one line in the stylesheet.' });
}
const BOUND = 2; // px: the selected reply may round by a pixel, never jump by the bar's height

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        await Emulation.setDeviceMetricsOverride({ width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
        await ev(`(() => { try { localStorage.clear(); } catch (e) {} return true; })()`).catch(() => {});
        await Page.navigate({ url: BASE }); await Page.loadEventFired(); await install();
        await coralReady(ev, 'startup', 'liveList', 'settings');
        await ev(`(async () => { localStorage.setItem('coral-live-view-mode', 'chat'); Object.defineProperty(document, 'hidden', { get: () => false });
            if (!window.__m.agents['qs-id']) window.__m.add('qs', 'qs', 0, { sleeping: false });
            window.__m.agents['qs-id'].msgs = ${JSON.stringify(MSGS)}.slice(); await window.selectLiveSession('qs', 'claude', 'qs-id', 'local'); return true; })()`);
        await waitFor(`document.querySelectorAll('#live-history-messages .chat-bubble[data-msg-key]').length >= ${MSGS.length}`, 'the chat is drawn', 8000);

        for (const [where, key] of [['at the end', 'a13'], ['scrolled up', 'a7']]) {
            const tag = `390 ${where}`;
            const sc = `document.getElementById('live-history-messages')`;
            if (key === 'a13') await ev(`(() => { const s = ${sc}; s.scrollTop = s.scrollHeight; return true; })()`);
            else await ev(`(() => { document.querySelector('#live-history-messages [data-msg-key="${key}"]').scrollIntoView({ block: 'center' }); return true; })()`);
            await waitFor(`(() => { const s = ${sc}; const t = Math.round(s.scrollTop); return window.__lastTop === t ? true : (window.__lastTop = t, false); })()`, `${tag}: the chat stops scrolling`, 4000);

            // Every frame: where the selected reply's top is, and whether the bar and the note box are up.
            await ev(`(() => { const b = document.querySelector('#live-history-messages [data-msg-key="${key}"]'); const rec = window.__rec = { frames: [], on: true };
                const tick = () => { if (!rec.on) return; const s = document.getElementById('chat-notes-strip'), p = document.querySelector('.chat-note-pop');
                    rec.frames.push({ top: Math.round(b.getBoundingClientRect().top * 10) / 10, bar: !!s && !s.hidden, pop: !!p && !p.hidden });
                    requestAnimationFrame(tick); }; // raf-ok: a per-frame sample of the reply's place is the measurement; each step below waits with waitFor
                requestAnimationFrame(tick); return true; })()`); // raf-ok: start the recorder before the selection

            // A real selection inside the reply, then what the browser sends after one.
            await ev(`(() => { const t = document.querySelector('#live-history-messages [data-msg-key="${key}"] .message-text'); const w = document.createTreeWalker(t, NodeFilter.SHOW_TEXT);
                let n; while ((n = w.nextNode())) { const i = n.nodeValue.indexOf('I filed the bug'); if (i >= 0) { const r = document.createRange(); r.setStart(n, i); r.setEnd(n, i + 40);
                    const s = getSelection(); s.removeAllRanges(); s.addRange(r); document.dispatchEvent(new Event('selectionchange')); return true; } } throw new Error('no words'); })()`);
            await waitFor(`(() => { const b = document.getElementById('chat-notes-strip'); return !!b && !b.hidden && !b.querySelector('button').hidden; })()`, `${tag}: the bar shows`, 6000);
            await waitFor(`window.__rec.frames.filter(f => f.bar).length >= 3`, `${tag}: frames with the bar`, 4000);
            await ev(`document.querySelector('#chat-notes-strip button').click()`);
            await waitFor(`!!document.querySelector('.chat-note-pop:not([hidden])')`, `${tag}: Ask opens the note box`, 4000);
            await waitFor(`(() => { const f = window.__rec.frames; return f.length >= 3 && f.slice(-3).every(x => x.pop && !x.bar); })()`, `${tag}: frames with the note box and no bar`, 4000);
            await ev(`document.querySelector('.chat-note-pop .btn:not(.btn-primary)').click()`); // Cancel
            await waitFor(`(() => { const f = window.__rec.frames; return f.length >= 3 && f.slice(-3).every(x => !x.pop && !x.bar); })()`, `${tag}: the note box closes`, 4000);
            const frames = await ev(`(() => { window.__rec.on = false; return window.__rec.frames; })()`);

            const top0 = frames[0].top;
            const moved = frames.map((f, i) => ({ i, d: Math.round((f.top - top0) * 10) / 10, bar: f.bar, pop: f.pop })).filter(f => Math.abs(f.d) > BOUND);
            const steps = ['bar', 'pop', 'closed'].map(s => frames.some(f => s === 'bar' ? f.bar : s === 'pop' ? f.pop : (!f.bar && !f.pop)));
            assert.deepEqual(steps, [true, true, true], `${tag}: the frames cover the bar, the note box and after`);
            assert.deepEqual(moved.slice(0, 6), [], `${tag}: the selected reply stays within ${BOUND} px of its place at every step (top ${top0}); frames that moved: ${JSON.stringify(moved.slice(0, 6))}`);
            await ev(`(() => { getSelection().removeAllRanges(); return true; })()`);
        }
        console.log('chat_ask_strip_steady: all checks passed');
    } finally { try { await client.close(); } catch { /* closed */ } }
})().catch(e => { console.error(e); process.exit(1); });
