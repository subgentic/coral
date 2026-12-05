// Analytics does not reflow under the reader while Waste fills in late (task #24324). The live walk saw the page grow 1769 -> 5674 px over a minute as sections drew. Here GET /api/analytics/waste
// is held: (1) its place is already reserved while it waits (failing first: it had no height, so the sections below were pulled down by the whole card when it arrived); (2) the reader, scrolled to the
// section below it, stays on that section when a tall card (40 agents) arrives in the same frame as that section is drawn again, at 1280 and at 390 (the browser's own scroll anchoring holds this: pinned
// so a change to the page cannot lose it). Isolated dev server.
const assert = require('node:assert/strict');
const { coralReady } = require('./helpers/wait');
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;

const BODY = () => ({
    days_asked: 7, team: '', generated_at: new Date().toISOString(),
    totals: { input_tokens: 1000, reread_tokens: 560, reread_share: 0.56, cache_expiries: 14, idle_compactions: 3 },
    rows: Array.from({ length: 40 }, (_, i) => ({ agent: `Agent ${i + 1}`, input_tokens: 10, reread_tokens: 5, reread_share: 0.5, cache_expiries: 1, idle_compactions: 0 })),
});

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const run = async (name, fn) => { try { await fn(); console.log('PASS ' + name); } catch (e) { console.log('FAIL ' + name + ': ' + (e && e.message)); process.exitCode = 1; } };
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        await Emulation.setDeviceMetricsOverride({ width: 1280, height: 700, deviceScaleFactor: 1, mobile: false });
        await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev);
        await ev(`(() => { window.__hold = { release: null };
            const R = window.fetch.bind(window);
            window.fetch = (u, o = {}) => { const url = new URL(String(u), location.origin);
                if (url.pathname === '/api/analytics/waste') return new Promise(res => { window.__hold.release = () => res(new Response(JSON.stringify(${JSON.stringify(BODY())}), { status: 200, headers: { 'Content-Type': 'application/json' } })); });
                return R(u, o); };
            return true; })()`);
        const place = async (tag) => {
            await ev(`window.switchNavTab('tokens'); true`);
            await ev(`(() => { const s = document.getElementById('cost-time-range'); s.value = s.value === 'day' ? 'week' : 'day'; s.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`); // a fresh read of Waste, held
            await waitFor(`document.getElementById('cost-page').getClientRects().length > 0 && !!window.__hold.release`, `${tag}: the Overview asked for Waste`, 15000);
            // the section the reader is on: the first visible one after Waste; the page is made long enough to scroll to it
            await ev(`(() => { document.getElementById('cost-page').style.paddingBottom = '2500px'; return true; })()`);
            // Waste is the Overview's last card since task #24410 (the answer first: the spend charts come before Limit waits and Waste), so a section of the test's own stands below it for the reader
            await ev(`(() => { const w = document.getElementById('cost-waste-section'); let s = [...document.querySelectorAll('#cost-dashboard-view .cost-section, #cost-dashboard-view .an-card')].filter(x => x.getClientRects().length && !w.contains(x) && !x.contains(w) && (w.compareDocumentPosition(x) & Node.DOCUMENT_POSITION_FOLLOWING))[0]; if (!s) { s = document.getElementById('zz-anchor-section') || document.createElement('section'); s.id = 'zz-anchor-section'; s.className = 'an-card cost-section'; s.innerHTML = '<h3>Below Waste</h3><p>' + 'A section the reader is on. '.repeat(20) + '</p>'; w.closest('.an-row').after(s); } s.dataset.anchorTest = '1'; s.scrollIntoView({ block: 'start' }); document.getElementById('cost-dashboard-view').scrollTop += 0; return !!s; })()`);
            await new Promise(r => setTimeout(r, 300)); // sleep-ok: the scroll settles after scrollIntoView; there is no event for it
        };
        const offset = () => ev(`(() => { const v = document.getElementById('cost-dashboard-view'); const a = document.querySelector('[data-anchor-test]'); return a ? String(a.getBoundingClientRect().top - v.getBoundingClientRect().top) : 'gone'; })()`);
        for (const [tag, w, h, mobile] of [['1280', 1280, 700, false], ['390', 390, 844, true]]) {
            await run(`${tag}: the section being read stays put when Waste arrives late`, async () => {
                await Emulation.setDeviceMetricsOverride({ width: w, height: h, deviceScaleFactor: 1, mobile });
                await ev(`document.querySelectorAll('[data-anchor-test]').forEach(x => delete x.dataset.anchorTest); window.__hold.release = null; true`);
                await place(tag);
                const reserved = await ev(`document.getElementById('cost-waste').getBoundingClientRect().height`);
                assert.ok(reserved >= 150, `${tag}: Waste's place is reserved while it is read (${reserved} px)`);
                const scroller = await ev(`document.getElementById('cost-dashboard-view').scrollTop`);
                assert.ok(scroller > 0, `${tag}: the reader is scrolled down (${scroller})`);
                const before = await offset(), page = await ev(`document.getElementById('cost-dashboard-view').scrollHeight`);
                // in one frame the card arrives above and the section being read is drawn again (a poll's redraw replaces its content: the browser's own anchor inside it is gone)
                await ev(`(() => { const a = document.querySelector('[data-anchor-test]'), h = a.innerHTML, box = document.getElementById('cost-waste'); const tall = document.createElement('div'); tall.style.height = '1500px'; box.replaceChildren(tall); a.replaceChildren(); a.innerHTML = h; window.__hold.release(); return true; })()`);
                await waitFor(`!!document.querySelector('#cost-waste .lw-card')`, `${tag}: the Waste card`, 8000); // the held read answers after: it replaces the placeholder
                await new Promise(r => setTimeout(r, 400)); // sleep-ok: a move is asserted absent, so the page is given time to move
                const after = await offset(), grown = await ev(`document.getElementById('cost-dashboard-view').scrollHeight`);
                assert.ok(Math.abs(Number(after) - Number(before)) <= 2, `${tag}: the section moved from ${before} to ${after} px (page ${page} -> ${grown})`);
            });
        }
    } finally { await client.close(); }
})().catch(e => { console.error('FAIL', e); process.exit(1); });
