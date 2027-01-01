// Task #30635 (Operator: the scroll-to-bottom button popped up while a Codex chat streamed untouched): a chat pinned at the bottom that the reader never touches stays pinned while
// tool steps, Coral reminders and roll-ups stream in; the jump-to-latest control never shows. 1280 and 390.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;
const { framesJs } = require('./helpers/wait');

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const S = `(window.__coralStatic || '/static/')`, C = `document.getElementById('live-history-messages')`;
    const frames = framesJs(3), problems = [];
    const check = (ok, what, info) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}${ok ? '' : ' ' + JSON.stringify(info)}`); if (!ok) problems.push(what); };
    const NOTICE = "You have 1 unread message on the message board. Run 'coral-board read' to see them.";
    const step = n => [{ type: 'assistant', text: '', tool_uses: [{ name: 'exec_command', tool_use_id: 'c' + n, input_summary: 'cmd ' + n, description: 'cmd ' + n }] }, { type: 'tool_result', tool_use_id: 'c' + n, tool_name: 'exec_command', content: 'ok ' + n }];
    const push = (msgs) => ev(`(async () => { const a = window.__m.agents['cx-id']; a.msgs.push(...${JSON.stringify(msgs)}); await (await import(${S} + 'live_chat.js')).refreshLiveHistory(); await ${frames}; return true; })()`);
    const state = () => ev(`(() => { const c = ${C}; return { pinned: T.state.autoScroll, dist: Math.round(c.scrollHeight - c.scrollTop - c.clientHeight), button: !document.querySelector('#chat-jump-latest button').hidden }; })()`);
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        for (const [w, h, mobile] of [[1280, 900, false], [390, 844, true]]) {
            const at = `${w}: `;
            await Emulation.setDeviceMetricsOverride({ width: w, height: h, deviceScaleFactor: 1, mobile }); await Emulation.setTouchEmulationEnabled({ enabled: mobile });
            await Page.navigate({ url: BASE }); await Page.loadEventFired(); await install();
            await ev(`localStorage.setItem('coral-live-view-mode', 'chat'); window.__m.add('cx', 'cx', 60, { sleeping: false, agent_type: 'codex' }); true`);
            await ev(`window.selectLiveSession('cx', 'codex', 'cx-id', 'local'); true`);
            await waitFor(`${C}.scrollHeight > ${C}.clientHeight * 2 && ${C}.scrollHeight - ${C}.scrollTop - ${C}.clientHeight < 50`, at + 'the chat at the bottom', 8000);
            await ev(`${C}.scrollTop = ${C}.scrollHeight; true`); await ev(frames);
            let bad = null, n = 0;
            const run = async (label, make) => { for (let i = 0; i < 12 && !bad; i++) { await push(make(++n)); const s = await state(); if (!s.pinned || s.dist > 2 || s.button) bad = { label, i, ...s }; } };
            await run('steps', k => step(k));
            await run('steps and reminders', k => [...step(k), { type: 'user', text: NOTICE }]);
            await run('steps, reminders and a reply', k => [...step(k), { type: 'user', text: NOTICE }, ...step(k + 1000), { type: 'assistant', text: 'Done ' + k, phase: 'commentary' }]);
            const pane = await ev(`${C}.clientHeight`), para = 'a line of the reply that is a little taller than the pane. '.repeat(8);
            let k = 0; while (k < 60) { await push([{ type: 'assistant', text: 'probe ' + k + '\n\n' + Array.from({ length: k }, () => para).join('\n\n') }]); const h = await ev(`[...${C}.querySelectorAll(':scope > .chat-bubble.assistant')].pop().offsetHeight`); if (h > pane * 1.1) { const s = await state(); if (!s.pinned || s.button || s.dist > 2) bad = { label: 'a reply a little taller than the pane', h, pane, ...s }; break; } k += 1; }
            check(!bad, at + 'an untouched pinned chat stays pinned and the jump control stays hidden while steps, reminders and replies stream in', bad);
        }
    } finally { await client.close(); }
    assert.deepEqual(problems, [], 'an untouched chat');
    console.log('PASS an untouched pinned chat stays pinned');
})().catch(e => { console.error(e); process.exit(1); });
