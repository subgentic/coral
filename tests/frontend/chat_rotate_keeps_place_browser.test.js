// A phone turned to landscape and back keeps the reader's place in an agent's chat (task #27252, J3 of the 390 jump hunt #27233). Turning a 390x844 phone to 844x390 reflows every message
// (and, past 640 px, swaps the phone layout for the desktop one); back at 390 the reader ended 6,418 px above the end (33,780 in one run), and a reader scrolled up was thrown to the end
// in landscape. At the end the chat stays at the end; scrolled up, the first message on screen stays first, with the same share of it above the top (its text reflows: a 251 px row
// is shorter in landscape, so the same px would put it off the top), or at the same offset when it starts below the top. Turning is
// simulated by resizing the viewport, as the tester did; four turns each way. Mock agent, isolated dev server.
const { connect } = require('./agent_view_harness');
const { framesJs } = require('./helpers/wait');
const BASE = require('./test_base').BASE;

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const failures = [];
    const check = (ok, label) => { console.log(`[${ok ? 'PASS' : 'FAIL'}] ${label}`); if (!ok) failures.push(label); };
    const C = `document.getElementById('live-history-messages')`;
    const PORTRAIT = { width: 390, height: 844 }, LANDSCAPE = { width: 844, height: 390 };
    const turn = async (v) => {
        await Emulation.setDeviceMetricsOverride({ ...v, deviceScaleFactor: 1, mobile: true });
        await ev(`window.dispatchEvent(new Event('orientationchange')); true`);
        await ev(framesJs(30));
    };
    const dist = () => ev(`(() => { const c = ${C}; return Math.round(c.scrollHeight - c.scrollTop - c.clientHeight); })()`);
    // the first message whose bottom is below the chat's top edge, and where its top sits against that edge
    const anchor = () => ev(`(() => { const c = ${C}, top = c.getBoundingClientRect().top;
        const r = [...c.children].find(e => e.getBoundingClientRect().height > 0 && e.getBoundingClientRect().bottom > top + 1);
        const id = r && (r.textContent.match(/R\\d+(?= lorem)/) || [r.textContent.trim().slice(0, 24)])[0];
        const b = r && r.getBoundingClientRect(); return r ? { i: id, off: Math.round(b.top - top), part: Math.round(1000 * Math.min(0, b.top - top) / b.height) / 1000 } : { i: null }; })()`);
    try {
        await Page.enable();
        await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        await Emulation.setDeviceMetricsOverride({ ...PORTRAIT, deviceScaleFactor: 1, mobile: true });
        await Emulation.setTouchEmulationEnabled({ enabled: true, maxTouchPoints: 5 });
        await Page.navigate({ url: BASE }); await Page.loadEventFired(); await install();
        await ev(`(() => { localStorage.setItem('coral-live-view-mode', 'chat'); window.__m.add('rot', 'R', 160, { sleeping: false });
            for (const m of window.__m.agents['rot-id'].msgs) { if (m.text) m.text = (m.text + ' ').repeat(4); if (typeof m.content === 'string') m.content = (m.content + ' ').repeat(3); } return true; })()`);
        await ev(`window.selectLiveSession('rot', 'claude', 'rot-id', 'local'); true`);
        await waitFor(`${C} && ${C}.children.length > 25 && ${C}.scrollHeight > ${C}.clientHeight * 8`, '390: the chat', 10000, `JSON.stringify({ c: !!${C}, kids: ${C}?.children.length, sh: ${C}?.scrollHeight, ch: ${C}?.clientHeight, mode: localStorage.getItem('coral-live-view-mode'), view: [...document.querySelectorAll('.view, [id$=-view]')].filter(e => e.offsetParent).map(e => e.id).slice(0, 5) })`);
        await waitFor(`(() => { const c = ${C}; return c.scrollHeight - c.scrollTop - c.clientHeight <= 1; })()`, '390: the chat opens at the end', 8000);

        // 1. at the end: every turn ends at the end
        for (let k = 1; k <= 4; k++) {
            await turn(LANDSCAPE);
            const l = await dist();
            check(l <= 1, `at the end, turn ${k} to landscape: still at the end (${l} px from it)`);
            await turn(PORTRAIT);
            const p = await dist();
            check(p <= 1, `at the end, turn ${k} back to 390: still at the end (${p} px from it)`);
        }

        // 2. scrolled up about 900 px: the first message on screen stays first, at the same offset
        await ev(`(() => { const c = ${C}; c.scrollTop = c.scrollHeight - c.clientHeight - 900; c.dispatchEvent(new Event('scroll')); return true; })()`);
        await ev(framesJs(6));
        const start = await anchor();
        const same = (a, b) => b.off < 0 ? Math.abs(a.part - b.part) <= 0.02 : Math.abs(a.off - b.off) <= 4; // the share above the top within 2%, or the px within 4
        check(start.i !== null && (await dist()) > 600, `scrolled up: the reader is ${await dist()} px above the end, first message ${start.i} at ${start.off} px`);
        for (let k = 1; k <= 4; k++) {
            await turn(LANDSCAPE);
            const l = await anchor(), ld = await dist();
            check(l.i === start.i && same(l, start) && ld > 1, `scrolled up, turn ${k} to landscape: message ${start.i} stays first at about ${start.off} px, ${start.part} of it above the top (now ${l.i} at ${l.off} px, ${l.part}, ${ld} px from the end)`);
            await turn(PORTRAIT);
            const p = await anchor(), pd = await dist();
            check(p.i === start.i && same(p, start), `scrolled up, turn ${k} back to 390: message ${start.i} stays first at about ${start.off} px, ${start.part} of it above the top (now ${p.i} at ${p.off} px, ${p.part}, ${pd} px from the end)`);
        }

        // 3. a message whose top is 20 px below the chat's top keeps those 20 px
        await ev(`(() => { const c = ${C}, edge = c.getBoundingClientRect().top; const r = [...c.children].find(e => e.getBoundingClientRect().top > edge + 40);
            c.scrollTop += r.getBoundingClientRect().top - edge - 20; c.dispatchEvent(new Event('scroll')); return true; })()`);
        await ev(framesJs(6));
        const at20 = await anchor();
        check(Math.abs(at20.off - 20) <= 1, `a message 20 px below the top: ${at20.i} at ${at20.off} px`);
        for (const [name, v] of [['to landscape', LANDSCAPE], ['back to 390', PORTRAIT]]) {
            await turn(v);
            const a = await anchor();
            check(a.i === at20.i && Math.abs(a.off - at20.off) <= 4, `20 px below the top, turn ${name}: ${at20.i} stays first at ${at20.off} px (now ${a.i} at ${a.off} px)`);
        }
    } finally { try { await client.close(); } catch (_) {} }
    if (failures.length) { console.error(`FAIL ${failures.length}:\n  ` + failures.join('\n  ')); process.exit(1); }
    console.log('\nPASS turning the phone keeps the reader\'s place, at the end and scrolled up');
})().catch(e => { console.error(e); process.exit(1); });
