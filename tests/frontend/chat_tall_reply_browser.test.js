// Task #27265 (Operator: "jumping down"): at the bottom of an agent chat, a new reply taller than the pane stops at its first line instead of jumping to its end (up to 3000 px in one frame),
// and the chat stops following (the jump control shows, with its dot); a shorter reply keeps following; a reply that grows past the pane just after it arrived stops the same way; a reply on
// screen as the chat opens is the reader's, not new; your own Send still goes to the bottom and follows. 1280 and 390.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;
const { framesJs } = require('./helpers/wait');

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const S = `(window.__coralStatic || '/static/')`, C = `document.getElementById('live-history-messages')`;
    const frames = framesJs(3), problems = [];
    const check = (ok, what, info) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}${ok ? '' : ' ' + JSON.stringify(info)}`); if (!ok) problems.push(what); };
    const reply = (k, paras) => ({ type: 'assistant', text: `reply ${k}\n\n` + Array.from({ length: paras }, (_, i) => `Paragraph ${i} of reply ${k}: ` + 'the next slice is ready for the gate. '.repeat(6)).join('\n\n') });
    const addReply = (k, paras) => ev(`(async () => { const a = window.__m.agents['tr-id']; a.msgs.push((${reply.toString()})(${k}, ${paras})); await (await import(${S} + 'live_chat.js')).refreshLiveHistory(); await ${frames}; return true; })()`);
    const dist = () => ev(`Math.round(${C}.scrollHeight - ${C}.scrollTop - ${C}.clientHeight)`);
    const replyTop = k => ev(`(() => { const c = ${C}, b = [...c.querySelectorAll(':scope > .chat-bubble.assistant')].find(e => e.textContent.includes('Paragraph 0 of reply ${k}:')); return b ? Math.round(b.getBoundingClientRect().top - c.getBoundingClientRect().top) + 1000 : null; })()`).then(v => v == null ? null : v - 1000); // +1000: a zero must not read as nothing
    const pinned = () => ev(`T.state.autoScroll`);
    const jumpShown = () => ev(`!document.querySelector('#chat-jump-latest button').hidden`);
    const toBottom = () => ev(`(async () => { const c = ${C}; c.scrollTop = c.scrollHeight; c.dispatchEvent(new Event('scroll')); await ${frames}; return true; })()`);
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        for (const [w, h, mobile] of [[1280, 900, false], [390, 844, true]]) {
            const at = `${w}: `;
            await Emulation.setDeviceMetricsOverride({ width: w, height: h, deviceScaleFactor: 1, mobile }); await Emulation.setTouchEmulationEnabled({ enabled: mobile });
            await Page.navigate({ url: BASE }); await Page.loadEventFired(); await install();
            await ev(`localStorage.setItem('coral-live-view-mode', 'chat'); window.__m.add('tr', 'tr', 150, { sleeping: false }); true`);
            await ev(`window.selectLiveSession('tr', 'claude', 'tr-id', 'local'); true`);
            await waitFor(`${C}.scrollHeight > ${C}.clientHeight * 3 && ${C}.scrollHeight - ${C}.scrollTop - ${C}.clientHeight < 50`, at + 'the chat at the bottom', 8000);
            await toBottom();
            const pane = await ev(`${C}.clientHeight`);

            await addReply(1, 2);
            check(await dist() <= 2 && await pinned(), at + 'a short reply is followed to the bottom', { dist: await dist() });

            await addReply(2, 40); // taller than the pane at 1280 and 390
            const h2 = await ev(`[...${C}.querySelectorAll(':scope > .chat-bubble.assistant')].pop().offsetHeight`);
            check(h2 > pane, at + 'the test reply is taller than the pane', { h2, pane });
            const t2 = await replyTop(2);
            check(t2 !== null && Math.abs(t2) <= 2, at + 'a tall reply stops at its first line, at the top of the pane', { t2: String(t2), dist: await dist(), last: await ev(`(() => { const c = ${C}, b = [...c.querySelectorAll(':scope > .chat-bubble.assistant')].pop(); return [b.textContent.slice(0, 40), Math.round(b.getBoundingClientRect().top - c.getBoundingClientRect().top), c.scrollTop, c.scrollHeight, c.clientHeight].join('|'); })()`) });
            check(!(await pinned()), at + 'and the chat stops following', await pinned());
            check(await jumpShown(), at + 'and the jump-to-latest control shows', await jumpShown());
            const before = await ev(`${C}.scrollTop`);
            await addReply(3, 2);
            check(Math.abs(await ev(`${C}.scrollTop`) - before) <= 2, at + 'a later reply does not move a reader who is reading on', { before, now: await ev(`${C}.scrollTop`) });

            // a tall reply that came in while the reader was reading higher up is theirs: back at the bottom, the next change of the chat does not throw them up to its first line
            await addReply(7, 40);
            check(!(await pinned()), at + 'a tall reply that arrives to a reader higher up does not move them', await pinned());
            await ev(`document.querySelector('#chat-jump-latest button').click(); true`);
            await waitFor(`T.state.autoScroll && ${C}.scrollHeight - ${C}.scrollTop - ${C}.clientHeight < 2`, at + 'jump to latest reaches the bottom of the reply that came while reading', 5000);
            await ev(`window.__m.agents['tr-id'].msgs.push({ type: 'user', text: 'and then?' }); (async () => { await (await import(${S} + 'live_chat.js')).refreshLiveHistory(); return true; })()`); await ev(frames);
            check(await dist() <= 2 && await pinned(), at + 'and the next change of the chat leaves them at the bottom', { dist: await dist(), pinned: await pinned(), rows: await ev(`[...${C}.children].slice(-4).map(x => [x.className.slice(0, 30), !!x._tallSeen, !!x._tallDone, x.offsetHeight].join('/')).join(' | ')`) });

            // jump to latest follows again; a tall reply that is already there is not stopped a second time
            await ev(`document.querySelector('#chat-jump-latest button').click(); true`);
            await waitFor(`T.state.autoScroll && ${C}.scrollHeight - ${C}.scrollTop - ${C}.clientHeight < 2`, at + 'jump to latest reaches the bottom', 5000);
            await addReply(4, 2);
            check(await dist() <= 2 && await pinned(), at + 'and the chat follows again', { dist: await dist() });

            // a reply that grows past the pane just after it arrives stops at its start too
            await addReply(5, 2);
            await ev(`(async () => { const b = [...${C}.querySelectorAll(':scope > .chat-bubble.assistant')].pop(); const d = document.createElement('div'); d.style.height = '${pane + 400}px'; d.textContent = 'a long block drawn late'; b.appendChild(d); await ${frames}; return true; })()`);
            const t5 = await replyTop(5);
            check(t5 !== null && Math.abs(t5) <= 2 && !(await pinned()), at + 'a reply that grows past the pane stops at its start', { t5, pinned: await pinned() });

            // your own Send goes to the bottom and follows; the reply to it, if tall, stops at its start
            await ev(`document.querySelector('#chat-jump-latest button').click(); true`);
            await waitFor(`T.state.autoScroll && ${C}.scrollHeight - ${C}.scrollTop - ${C}.clientHeight < 2`, at + 'back at the bottom', 5000);
            await ev(`(async () => { const i = document.getElementById('command-input'); i.value = 'a message from the reader'; i.dispatchEvent(new Event('input', { bubbles: true })); window.sendCommand(); await ${frames}; return true; })()`);
            check(await dist() <= 2 && await pinned(), at + 'Send goes to the bottom and follows', { dist: await dist() });
            await addReply(6, 40);
            const t6 = await replyTop(6);
            check(t6 !== null && Math.abs(t6) <= 2, at + 'the tall reply to it stops at its start', { t6 });

            // a chat opened with a tall last reply on screen is at its end, as before
            await ev(`window.__m.add('tr2', 'tr2', 0, { sleeping: false }); const a = window.__m.agents['tr2-id']; for (let i = 0; i < 40; i++) a.msgs.push({ type: 'assistant', text: 'old ' + i }); a.msgs.push((${reply.toString()})(99, 40)); true`);
            await ev(`window.selectLiveSession('tr2', 'claude', 'tr2-id', 'local'); true`);
            await waitFor(`${C}.textContent.includes('reply 99')`, at + 'the second chat is drawn', 8000); await ev(frames);
            check(await dist() <= 2, at + 'a tall reply already there when the chat opens is shown at its end, as before', { dist: await dist() });
        }
    } finally { await client.close(); }
    assert.deepEqual(problems, [], 'a tall reply');
    console.log('PASS a tall reply stops at its start, a short one is followed');
})().catch(e => { console.error(e); process.exit(1); });
