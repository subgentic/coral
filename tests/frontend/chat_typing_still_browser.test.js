// Typing in the agent chat moves nothing when no message arrives (task #23886, the Operator on v2.1.25: 'the chat is jumping around a bit sometimes while
// I'm typing even though nothing appears to be changing'). The chat's Stop in the box's toolbar was drawn only while the agent works (display none when idle)
// and said 'Stop' only while the box was empty: the agent starting or ending a turn, or the first letter typed, changed the toolbar's width, and at some
// widths of the chat (a band around 870-900 px of window at the default sidebar; another band with the dock open) the toolbar went to two rows and back,
// so the box changed height by a row and the whole chat moved under the person typing. Stop now says Stop in every state, so typing never changes its width;
// an idle agent still has no Stop (#7065, task #23952). Measured with the app's own state paths (applyTerminalDot sets data-can-stop, syncAgentKeys sets
// data-stop-now) at every 6 px from 700 to 1400 and on phones: the box, the chat and Send stay where they are when the box goes from empty to typed, idle or working.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;
const { framesJs } = require('./helpers/wait');

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const S = `(window.__coralStatic || '/static/')`;
    const C = `document.getElementById('live-history-messages')`;
    const problems = [];
    let measured = 0;
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        for (const mobile of [false, true]) {
            const widths = mobile ? [320, 360, 390, 430] : Array.from({ length: 118 }, (_, i) => 700 + i * 6);
            await Emulation.setDeviceMetricsOverride({ width: widths[0], height: 900, deviceScaleFactor: 1, mobile }); await Emulation.setTouchEmulationEnabled({ enabled: mobile });
            await Page.navigate({ url: BASE }); await Page.loadEventFired(); await install();
            await ev(`localStorage.setItem('coral-live-view-mode', 'chat'); window.__m.add('jl', 'jl', 60, { sleeping: false }); true`);
            await ev(`window.selectLiveSession('jl', 'claude', 'jl-id', 'local'); true`);
            await waitFor(`${C}.scrollHeight > ${C}.clientHeight && document.getElementById('command-pane').classList.contains('chat-mode')`, 'the chat drawn', 8000);
            await ev(`import(${S} + 'agent_keys.js').then(() => true)`);
            for (const w of widths) {
                await Emulation.setDeviceMetricsOverride({ width: w, height: 900, deviceScaleFactor: 1, mobile });
                const r = await ev(`(async () => {
                    const [st, keys] = await Promise.all([import(${S} + 'session_state.js'), import(${S} + 'agent_keys.js')]);
                    const pane = document.getElementById('command-pane'), box = document.getElementById('command-input'), dot = document.getElementById('terminal-status-dot');
                    const frames = () => ${framesJs(2)};
                    const base = { session_id: 'jl-id', name: 'jl', agent_type: 'claude', sleeping: false };
                    const send = () => document.querySelector('#command-pane .btn-send') || document.getElementById('mobile-send-btn');
                    const look = async (working, text) => {
                        const row = { ...base, working };
                        st.applyTerminalDot(dot, row);          // what a live update does to the header dot and the Stop's data-can-stop
                        box.value = text; box.dispatchEvent(new Event('input', { bubbles: true }));
                        keys.syncAgentKeys(row);                // what it does to the box's keys: data-stop-now
                        await frames();
                        const s = send();
                        return { box: Math.round(pane.getBoundingClientRect().height), chat: ${C}.clientHeight, send: s ? Math.round(s.getBoundingClientRect().left) : -1, top: Math.round(box.getBoundingClientRect().top) };
                    };
                    await look(false, ''); await new Promise(res => setTimeout(res, 120)); await look(false, ''); // sleep-ok: the window was just resized; its own resize work (the box's autosize, observers) runs first, then the measuring starts
                    const out = { idleEmpty: await look(false, ''), workingEmpty: await look(true, ''), workingTyped: await look(true, 'h'), workingLonger: await look(true, 'hello'), idleTyped: await look(false, 'hello') };
                    await look(false, '');
                    return out;
                })()`);
                measured++;
                // typing compares with the same agent state's empty box: an idle agent's bar has no Stop at all (#7065), so a turn starting or ending may change the bar (task #23952)
                for (const [ref, ks] of [['idleEmpty', ['idleTyped']], ['workingEmpty', ['workingTyped', 'workingLonger']]]) for (const k of ks)
                    for (const f of ['box', 'chat', 'send', 'top']) if (r[k][f] !== r[ref][f]) problems.push(`${mobile ? 'phone' : 'desktop'} ${w} px: ${f} is ${r[ref][f]} ${ref}, ${r[k][f]} ${k}`);
            }
        }
    } finally { await client.close(); }
    assert.ok(measured >= 120, `measured ${measured} widths`);
    assert.deepEqual(problems.slice(0, 40), [], `typing moved the chat (${problems.length} differences):\n  ` + problems.slice(0, 40).join('\n  '));
    console.log(`PASS typing moves nothing: the box, the chat and Send hold at ${measured} widths, idle or working, empty or typed (each state against its own empty box)`);
})().catch(e => { console.error(e); process.exit(1); });
