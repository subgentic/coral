// Tasks #27265 and #30635: an untouched chat at the bottom follows a reply of any height (the Operator: stay pinned unless the reader scrolls, and never jump back down); a reader who scrolled up stays put. Originally (#27265): at the bottom of an agent chat, a new reply taller than the pane stops at its first line instead of jumping to its end (up to 3000 px in one frame),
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

            // an untouched chat follows a reply of any height: just over the pane, and far past it (#30635)
            await addReply(2, 40);
            const h2 = await ev(`[...${C}.querySelectorAll(':scope > .chat-bubble.assistant')].pop().offsetHeight`);
            check(h2 > pane * 3, at + 'the test reply is far taller than the pane', { h2, pane });
            check(await dist() <= 2 && await pinned() && !(await jumpShown()), at + 'a tall reply is followed to its end, the jump control stays hidden', { dist: await dist(), pinned: await pinned() });

            // the reader scrolls up: the chat stays where they put it as replies, steps and reminders arrive, and never goes back down by itself
            await ev(`(async () => { const c = ${C}; c.scrollTop -= 700; c.dispatchEvent(new Event('scroll')); await ${frames}; return true; })()`);
            check(!(await pinned()) && await jumpShown(), at + 'scrolling up stops the following and shows the jump control', { pinned: await pinned() });
            const before = await ev(`${C}.scrollTop`);
            await addReply(3, 2);
            await addReply(7, 40);
            await ev(`window.__m.agents['tr-id'].msgs.push({ type: 'assistant', text: '', tool_uses: [{ name: 'Bash', tool_use_id: 'x1', input_summary: 'ls', description: 'ls' }] }, { type: 'tool_result', tool_use_id: 'x1', tool_name: 'Bash', content: 'ok' }, { type: 'user', text: "You have 1 unread message on the message board. Run 'coral-board read' to see them." }); (async () => { await (await import(${S} + 'live_chat.js')).refreshLiveHistory(); return true; })()`); await ev(frames);
            check(!(await pinned()) && Math.abs(await ev(`${C}.scrollTop`) - before) <= 2, at + 'replies, steps and a reminder do not move a reader who scrolled up', { before, now: await ev(`${C}.scrollTop`), pinned: await pinned() });
            await ev(`document.querySelector('#chat-jump-latest button').click(); true`);
            await waitFor(`T.state.autoScroll && ${C}.scrollHeight - ${C}.scrollTop - ${C}.clientHeight < 2`, at + 'jump to latest reaches the bottom', 5000);
            await addReply(4, 2);
            check(await dist() <= 2 && await pinned(), at + 'and the chat follows again', { dist: await dist() });

            // your own Send goes to the bottom and follows, and so does a tall reply to it
            await ev(`(async () => { const i = document.getElementById('command-input'); i.value = 'a message from the reader'; i.dispatchEvent(new Event('input', { bubbles: true })); window.sendCommand(); await ${frames}; return true; })()`);
            check(await dist() <= 2 && await pinned(), at + 'Send goes to the bottom and follows', { dist: await dist() });
            await addReply(6, 40);
            check(await dist() <= 2 && await pinned(), at + 'the tall reply to it is followed', { dist: await dist() });

            // a chat opened with a tall last reply on screen is at its end, as before
            await ev(`window.__m.add('tr2', 'tr2', 0, { sleeping: false }); const a = window.__m.agents['tr2-id']; for (let i = 0; i < 40; i++) a.msgs.push({ type: 'assistant', text: 'old ' + i }); a.msgs.push((${reply.toString()})(99, 40)); true`);
            await ev(`window.selectLiveSession('tr2', 'claude', 'tr2-id', 'local'); true`);
            await waitFor(`${C}.textContent.includes('reply 99')`, at + 'the second chat is drawn', 8000); await ev(frames);
            check(await dist() <= 2, at + 'a tall reply already there when the chat opens is shown at its end, as before', { dist: await dist() });
        }
    } finally { await client.close(); }
    assert.deepEqual(problems, [], 'a tall reply');
    console.log('PASS a tall reply is followed while pinned; a reader who scrolled up is left alone');
})().catch(e => { console.error(e); process.exit(1); });
