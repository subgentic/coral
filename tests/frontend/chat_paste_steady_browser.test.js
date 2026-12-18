// #27805 (the Operator: "a bit of flicker on the chat after I paste"): a paste that makes the command box taller must move the chat in the same frame, so the box never covers the newest
// message for a frame and the text does not jump a frame later. Text of six lines pasted into the agent chat's box, frame by frame, at 1280 and 390 px, chat pinned to the bottom and scrolled up.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const { coralReady, framesJs } = require('./helpers/wait');
const PASTE = Array.from({ length: 6 }, (_, i) => `pasted line ${i + 1}`).join('\n');

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install, select } = await connect();
    const problems = [];
    const C = `document.getElementById('live-history-messages')`;
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        for (const [w, h, mobile] of [[1280, 800, false], [390, 844, true]]) {
            const at = `${w} px: `;
            await Emulation.setDeviceMetricsOverride({ width: w, height: h, deviceScaleFactor: 1, mobile }); await Emulation.setTouchEmulationEnabled({ enabled: mobile });
            await Page.navigate({ url: process.env.CORAL_TEST_URL + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev);
            await ev("localStorage.setItem('coral-live-view-mode', 'chat'); window.__m.add('cl-a', 'A', 30, { sleeping: false }); true");
            await select('cl-a'); await waitFor('window.__rendered().length > 0', 'conversation');
            await ev(`(() => { let sc = ${C}; while (sc && !(sc.scrollHeight > sc.clientHeight + 1 && /(auto|scroll)/.test(getComputedStyle(sc).overflowY))) sc = sc.parentElement; window.__sc = sc; sc.scrollTop = sc.scrollHeight; const i = document.getElementById('command-input'); i.value = ''; i.focus(); return true; })()`); // the first width's draft is kept per agent: start empty
            await waitFor(`document.getElementById('command-input').offsetHeight < 80`, at + 'the empty box', 5000);
            const base = await ev(`Math.round(document.getElementById('command-input').getBoundingClientRect().height)`);
            await ev(`window.__fr = []; (async () => { for (let i = 0; i < 24; i++) { await ${framesJs(1)}; const last = [...${C}.children].filter(e => e.getClientRects().length).pop(), box = document.getElementById('command-input').getBoundingClientRect();
                window.__fr.push({ boxH: Math.round(box.height), covered: Math.round(last.getBoundingClientRect().bottom - box.top), top: Math.round(window.__sc.scrollTop) }); } window.__fr.done = true; })(); true`);
            await client.Input.insertText({ text: PASTE });
            await waitFor('window.__fr.done === true', at + 'frames sampled', 10000);
            const fr = await ev('window.__fr');
            const grew = fr.findIndex(f => f.boxH > base);
            if (grew < 0) { problems.push(`${at}the box did not grow (base ${base}: ${JSON.stringify(fr.slice(0, 6))})`); continue; }
            const bad = fr.filter(f => f.covered > 1);
            if (bad.length) problems.push(`${at}${bad.length} frame(s) with the box over the newest message (by ${bad.map(f => f.covered).join(', ')} px)`);
            const moves = fr.slice(grew + 1).filter((f, i, a) => f.top !== (i ? a[i - 1].top : fr[grew].top)).length;
            if (moves > 0) problems.push(`${at}the chat moved in ${moves} frame(s) after the box grew: it must move in the frame the box grows`);
        }
    } finally { await client.close(); }
    assert.deepEqual(problems, [], 'a paste steady:\n  ' + problems.join('\n  '));
    console.log('PASS a multi-line paste moves the chat in the frame the box grows');
})().catch(e => { console.error(e); process.exit(1); });
