// Task #26067: chat_starting_instructions failed under load (3 shards, CPU x4: 5 of 30 at 390), "sent message is at latest (80)" with auto-follow off. Send empties the box,
// the box gets 80 px shorter and keep_gap.js moved the view by that from the last scroll position seen; when layout ran before the frame (under load), the browser had already pulled
// the view back and its scroll event came first, so the change was taken off twice: 80 px short of the bottom, read as a scroll up, auto-follow off. This forces that order.
// A view pinned at the bottom stays there when the box shrinks or grows; a view scrolled up keeps its text where it was (#15401). 1280 and 390, isolated dev server.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const { coralReady, framesJs } = require('./helpers/wait');
const BASE = require('./test_base').BASE;

(async () => {
    const { client, Page, Emulation, ev, PRELOAD, install } = await connect();
    const problems = [];
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        for (const width of [1280, 390]) {
            await Emulation.setDeviceMetricsOverride({ width, height: 844, deviceScaleFactor: 1, mobile: width === 390 });
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev, 'startup');
            await ev(`import((window.__coralStatic || '/static/') + 'keep_gap.js').then(m => { document.getElementById('kg-probe')?.remove();
                const wrap = document.createElement('div'); wrap.id = 'kg-probe'; wrap.style.cssText = 'position:fixed;inset:0 auto auto 0;width:300px;height:400px;display:flex;flex-direction:column;z-index:99999;background:#fff';
                const sc = document.createElement('div'); sc.style.cssText = 'flex:1;min-height:0;overflow:auto'; sc.innerHTML = '<div style="height:2000px">messages</div>';
                const box = document.createElement('textarea'); box.style.cssText = 'height:120px;flex:none;box-sizing:border-box'; wrap.append(sc, box); document.body.append(wrap);
                window.__kg = { sc, box, gap: () => sc.scrollHeight - sc.scrollTop - sc.clientHeight }; m.keepGap(sc, box); return true; })`);
            // pinned at the bottom, its scroll event seen
            await ev(`(window.__kg.sc.scrollTop = window.__kg.sc.scrollHeight, true)`); await ev(framesJs(3));
            // Send empties the box: it gets 80 px shorter, and something reads layout before the frame (the browser pulls the view back at once, and under load its scroll event is handled before the ResizeObserver's: sent here as it came)
            await ev(`(() => { const k = window.__kg; k.box.style.height = '40px'; void k.sc.scrollTop; k.sc.dispatchEvent(new Event('scroll')); return true; })()`); await ev(framesJs(4));
            const shrunk = await ev(`window.__kg.gap()`);
            if (shrunk > 1) problems.push(`${width}: pinned view, box 80 px shorter: ${shrunk} px short of the bottom`);
            // and grows again (typing): still at the bottom
            await ev(`(() => { const k = window.__kg; k.box.style.height = '120px'; void k.sc.scrollTop; k.sc.dispatchEvent(new Event('scroll')); return true; })()`); await ev(framesJs(4));
            const grown = await ev(`window.__kg.gap()`);
            if (grown > 1) problems.push(`${width}: pinned view, box 80 px taller: ${grown} px short of the bottom`);
            // scrolled up, then Send: the box shrinks and the view goes to the bottom before the ResizeObserver runs; it stays at the bottom
            await ev(`(window.__kg.sc.scrollTop = 0, true)`); await ev(framesJs(3));
            await ev(`(() => { const k = window.__kg; k.box.style.height = '40px'; k.sc.scrollTop = k.sc.scrollHeight; k.sc.dispatchEvent(new Event('scroll')); return true; })()`); await ev(framesJs(4));
            const sent = await ev(`window.__kg.gap()`);
            if (sent > 1) problems.push(`${width}: scrolled up, box 80 px shorter and sent to the bottom: ${sent} px short of the bottom`);
            await ev(`(window.__kg.box.style.height = '120px', true)`); await ev(framesJs(4));
            // scrolled up: the text just above the box stays just above it as the box grows and shrinks (#15401)
            await ev(`(window.__kg.sc.scrollTop = 600, true)`); await ev(framesJs(3));
            const before = await ev(`window.__kg.sc.scrollTop + (${width} < 768 ? 0 : window.__kg.sc.clientHeight)`);
            await ev(`(window.__kg.box.style.height = '200px', true)`); await ev(framesJs(4));
            const after = await ev(`window.__kg.sc.scrollTop + (${width} < 768 ? 0 : window.__kg.sc.clientHeight)`);
            if (Math.abs(after - before) > 1) problems.push(`${width}: scrolled up, box 80 px taller: the line above the box moved by ${after - before} px`);
            await ev(`(document.getElementById('kg-probe').remove(), true)`);
        }
    } finally { await client.close(); }
    assert.deepEqual(problems, [], 'keep_gap pinned:\n  ' + problems.join('\n  '));
    console.log('PASS keep_gap: a view pinned at the bottom stays there as the box shrinks and grows; a view scrolled up keeps its text in place');
})().catch(e => { console.error(e); process.exit(1); });
