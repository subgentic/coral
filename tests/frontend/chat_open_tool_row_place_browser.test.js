// Opening a tool row at the end of the chat keeps the tapped row where it is (task #27253; Beta Tester 1: "1 step" at the bottom moved 41 px up at 1280, a call 115/361 px up at 390).
// The chat stays pinned to the end while rows grow on their own, but a row the reader opens is the reader's: its summary must not move (within 2 px). 1280 and 390 px.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;
const { framesJs } = require('./helpers/wait');

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const C = `document.getElementById('live-history-messages')`;
    const frames = framesJs(3);
    const problems = [];
    // a real mouse click, as the reader's: a script click() does not order 'toggle' and the frame the way the browser does
    const tap = async sel => {
        const p = await ev(`(() => { const r = ${sel}.getBoundingClientRect(); return { x: r.left + 12, y: r.top + r.height / 2 }; })()`);
        for (const type of ['mousePressed', 'mouseReleased']) await client.Input.dispatchMouseEvent({ type, x: p.x, y: p.y, button: 'left', clickCount: 1 });
    };
    const ROWS = (n, body) => `<details class="${n}"><summary class="work-group-summary">${n} summary</summary><div style="height:${body}px">${n} body</div></details>`;
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        for (const [w, h, mobile] of [[1280, 900, false], [390, 844, true]]) {
            const at = `${w} px: `;
            await Emulation.setDeviceMetricsOverride({ width: w, height: h, deviceScaleFactor: 1, mobile }); await Emulation.setTouchEmulationEnabled({ enabled: mobile });
            await Page.navigate({ url: BASE }); await Page.loadEventFired(); await install();
            await ev(`localStorage.setItem('coral-live-view-mode', 'chat'); window.__m.add('ot', 'ot', 60, { sleeping: false }); true`);
            await ev(`window.selectLiveSession('ot', 'claude', 'ot-id', 'local'); true`);
            await waitFor(`${C}.scrollHeight > ${C}.clientHeight * 2 && ${C}.scrollHeight - ${C}.scrollTop - ${C}.clientHeight < 50`, at + 'the chat at the bottom', 8000);
            for (const [name, body] of [['work-group', 300], ['tool-call', 120]]) {
                await ev(`(() => { const c = ${C}; c.insertAdjacentHTML('beforeend', ${JSON.stringify(ROWS(name, body))}); return true; })()`);
                await ev(frames);
                const d0 = await ev(`Math.round(${C}.scrollHeight - ${C}.scrollTop - ${C}.clientHeight)`);
                if (d0 > 2) { problems.push(`${at}${name}: not at the end before the tap (${d0} px)`); continue; }
                const sel = `${C}.querySelector('details.${name} > summary')`;
                const before = await ev(`Math.round(${sel}.getBoundingClientRect().top)`);
                await tap(sel);
                await waitFor(`${C}.querySelector('details.${name}').open`, at + name + ' opened', 3000);
                await ev(frames);
                const after = await ev(`Math.round(${sel}.getBoundingClientRect().top)`);
                if (Math.abs(after - before) > 2) problems.push(`${at}opening a ${name} at the end moved its row ${before - after} px up`);
                // closed again at the end, the chat is pinned again: a row that arrives afterwards is followed
                await tap(sel); await ev(frames);
                await ev(`${C}.insertAdjacentHTML('beforeend', '<div class="qa-late" style="height:200px">late</div>'); true`); await ev(frames);
                const late = await ev(`Math.round(${C}.scrollHeight - ${C}.scrollTop - ${C}.clientHeight)`);
                if (late > 2) problems.push(`${at}${name}: closed again, a new row was not followed (${late} px short of the end)`);
                await ev(`${C}.querySelector('.qa-late').remove(); ${C}.querySelector('details.${name}').remove(); true`);
            }
            // the rolled-up bar ("2 updates · 8 steps"): a real run of two groups, whose groups are shown in the bar's own toggle listener
            await ev(`(async () => { const m = await import('/static/chat_content.js'), c = ${C}; for (let g = 0; g < 2; g++) for (let i = 0; i < 4; i++) { const el = document.createElement('div'); el.className = 'tool-call qa-step'; el.style.height = '60px'; el.innerHTML = '<span class="tool-call-label">step ' + i + '</span>'; m.appendWork(c, el, { newGroup: i === 0 }); } return true; })()`);
            await waitFor(`!!${C}.querySelector('details.work-rollup')`, at + 'the rolled-up bar', 3000);
            await ev(frames);
            const bar = `${C}.querySelector('details.work-rollup > summary')`;
            const y0 = await ev(`Math.round(${bar}.getBoundingClientRect().top)`);
            await tap(bar);
            await waitFor(`${C}.querySelector('details.work-rollup').open`, at + 'the bar opened', 3000);
            await ev(frames);
            const y1 = await ev(`Math.round(${bar}.getBoundingClientRect().top)`);
            if (Math.abs(y1 - y0) > 2) problems.push(`${at}opening the rolled-up bar at the end moved it ${y0 - y1} px up`);
        }
    } finally { await client.close(); }
    assert.deepEqual(problems, [], 'an opened row moved:\n  ' + problems.join('\n  '));
    console.log('PASS an opened tool row at the end stays where it was tapped');
})().catch(e => { console.error(e); process.exit(1); });
