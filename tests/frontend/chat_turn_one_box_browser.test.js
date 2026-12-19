// #27805 (the Operator): while a turn streams, its steps and Coral's reminders, with no reply between them, all go into ONE collapsed box ("N steps"); a new step only bumps the count. Nothing collapses
// when the turn ends, so the reply text does not move: at the bottom, and with the reader scrolled up. 1280 and 390 px, a mock agent whose messages arrive one turn step at a time.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const { coralReady } = require('./helpers/wait');
const NOTICE = "You have 2 unread messages on the message board. Run 'coral-board read' to see them.";
const REPLY = 'Here is my final reply to you.';

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install, select } = await connect();
    const problems = [];
    const C = `document.getElementById('live-history-messages')`;
    const push = msgs => ev(`window.__m.agents['cl-a-id'].msgs.push(...${JSON.stringify(msgs)}); true`);
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        for (const [w, h, mobile] of [[1280, 800, false], [390, 844, true]]) {
            for (const scrolledUp of [false, true]) {
                const at = `${w} px${scrolledUp ? ', reader scrolled up' : ''}: `;
                await Emulation.setDeviceMetricsOverride({ width: w, height: h, deviceScaleFactor: 1, mobile }); await Emulation.setTouchEmulationEnabled({ enabled: mobile });
                await Page.navigate({ url: process.env.CORAL_TEST_URL + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev);
                await ev("localStorage.setItem('coral-live-view-mode', 'chat'); window.__m.add('cl-a', 'A', 30, { sleeping: false }); true");
                await select('cl-a'); await waitFor('window.__rendered().length > 0', 'conversation');
                await ev(`(() => { let sc = ${C}; while (sc && !(sc.scrollHeight > sc.clientHeight + 1 && /(auto|scroll)/.test(getComputedStyle(sc).overflowY))) sc = sc.parentElement; window.__sc = sc; sc.scrollTop = scrolledUp ? 600 : sc.scrollHeight; return true; })()`.replace('scrolledUp', String(scrolledUp)));
                const boxes = () => ev(`[...${C}.querySelectorAll(':scope > .work-group')].filter(g => g.getClientRects().length).length`);
                for (let n = 1; n <= 4; n++) {
                    // reminder, step, reminder, step...: no reply between them, so they are ONE box that only counts up (the Operator, #27805); the agent's one-line preamble rides in the step's own message
                    await push([{ type: 'user', content: NOTICE }, { type: 'assistant', text: `Now I will do step ${n} for you.`, tool_uses: [{ name: 'Bash', tool_use_id: 'c' + n, input_summary: 'step ' + n, description: 'step ' + n }] }, { type: 'tool_result', tool_use_id: 'c' + n, tool_name: 'Bash', content: 'ok' }]);
                    await waitFor(`[...${C}.querySelectorAll('.tool-call-label')].some(l => l.textContent.includes('step ${n}'))`, at + `step ${n} on the page`, 10000);
                }
                const b = await boxes(); if (b !== 1) problems.push(`${at}${b} step boxes while the turn streams, not one`);
                const count = await ev(`${C}.querySelector(':scope > .work-group .work-group-count').textContent`);
                if (!/^\d+ steps?$/.test(count)) problems.push(`${at}the box count reads "${count}"`);
                if (await ev(`!!${C}.querySelector(':scope > .work-group[open]')`)) problems.push(`${at}the box opened by itself`);
                await push([{ type: 'assistant', text: REPLY }]);
                await waitFor(`[...${C}.querySelectorAll(':scope > .chat-bubble.assistant')].some(b => b.textContent.includes(${JSON.stringify(REPLY)}))`, at + 'the reply on the page', 10000);
                const reply = `[...${C}.querySelectorAll(':scope > .chat-bubble.assistant')].find(b => b.textContent.includes(${JSON.stringify(REPLY)}))`;
                const place = () => ev(`(() => { const r = ${reply}.getBoundingClientRect(), s = window.__sc.getBoundingClientRect(); return Math.round(r.top - s.top + window.__sc.scrollTop); })()`);
                const before = await place();
                // the turn ends: the poll runs again and a "finished" state lands; nothing in the chat may move
                await ev(`window.__m.agents['cl-a-id'].ended = false; true`);
                const until = await ev(`performance.now() + 2600`); await waitFor(`performance.now() > ${until}`, at + 'one more chat poll with nothing new', 10000); // the turn's end: a clock condition, not a fixed sleep
                const after = await place();
                if (Math.abs(after - before) > 3) problems.push(`${at}the reply moved ${after - before} px when the turn ended`);
                if (await boxes() !== 1) problems.push(`${at}the box count changed at the end of the turn`);
                if (await ev(`!${reply}.classList.contains('turn-final') || ${reply}.parentElement !== ${C}`)) problems.push(`${at}the final reply is not outside the box`);
            }
        }
    } finally { await client.close(); }
    assert.deepEqual(problems, [], 'a turn is one box:\n  ' + problems.join('\n  '));
    console.log('PASS a turn streams into one box and its end moves nothing');
})().catch(e => { console.error(e); process.exit(1); });
