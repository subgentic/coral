// Task #24213: the Spread panel on the Queue tab (the top-level /queue page): this computer's boxes with the slots held now and the runs of the last 4 hours, and the three results in words, below the queue table.
// It reads GET /api/resource-spread (stubbed). 1280 and 390, nothing sideways; a refused read draws no panel.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;
const { coralReady } = require('./helpers/wait');

const SPREAD = { boxes: [
    { box: 'epoch-go', slots: 2, held: 1, runs: 14, test_runs: 12, by_kind: { 'go test': 9, 'node (CDP)': 3 } },
    { box: 'mac-heavy', slots: 2, held: 0, runs: 6, test_runs: 4, by_kind: { 'go test': 4 } }],
    boxes_used: 2, long_waits: [], fallbacks: [], setup_faults: 0, accepted_boxes: false, accepted_waits: true, accepted_falls: true, dropped: 0 };

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const problems = [];
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        await Emulation.setDeviceMetricsOverride({ width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
        await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev);
        await ev(`(() => { const iso = ms => new Date(Date.now() + ms).toISOString(); window.__spreadStatus = 200;
            const queue = { resources: [{ name: 'mac-heavy', slots: 1, machine: 'Mac', holders: [{ id: 1, agent: 'Backend Dev', note: 'go test ./...', granted_at: iso(-60000), lease_until: iso(1500000) }], queue: [] }] };
            const R = window.fetch.bind(window);
            window.fetch = (u, o = {}) => { const url = new URL(String(u), location.origin);
                const ok = (b, s = 200) => Promise.resolve(new Response(JSON.stringify(b), { status: s, headers: { 'Content-Type': 'application/json' } }));
                if (url.pathname === '/api/resources' && (!o.method || o.method === 'GET')) return ok(queue);
                if (url.pathname === '/api/resource-spread') return window.__spreadStatus === 200 ? ok(${JSON.stringify(SPREAD)}) : ok({ error: 'no' }, window.__spreadStatus);
                return R(u, o); };
            return true; })()`);
        await ev(`window.switchNavTab('queue'); true`);
        await waitFor(`[...document.querySelectorAll('#queue-tab-body .queue-spread h3')].some(h => /Spread across computers/.test(h.textContent))`, 'the Spread panel on the Queue tab', 10000);
        for (const [w, mobile] of [[1280, false], [390, true]]) {
            await Emulation.setDeviceMetricsOverride({ width: w, height: 900, deviceScaleFactor: 1, mobile });
            await new Promise(r => setTimeout(r, 400)); // sleep-ok: the layout settles after the resize
            const t = await ev(`(() => { const c = document.querySelector('#queue-tab-body .queue-spread'); return c ? c.textContent.replace(/\\s+/g, ' ').trim() : ''; })()`);
            if (!/epoch-go/.test(t) || !/1 of 2/.test(t) || !/go test 9, node \(CDP\) 3/.test(t)) problems.push(w + ': the boxes are not in the panel: ' + t.slice(0, 300));
            if (!/Not met: Test commands ran on 2 computers \(the goal is 3 or more\)/.test(t)) problems.push(w + ': the first result is missing: ' + t.slice(0, 400));
            if (!/Met: No wait over 5 minutes/.test(t)) problems.push(w + ': the second result is missing');
            if (await ev(`document.documentElement.scrollWidth > window.innerWidth + 1`)) problems.push(w + ': the page scrolls sideways');
            const below = await ev(`(() => { const tb = document.querySelector('#queue-tab-body .queue-tab-table'), c = document.querySelector('#queue-tab-body .queue-spread'); return !!tb && !!c && !!(tb.compareDocumentPosition(c) & Node.DOCUMENT_POSITION_FOLLOWING); })()`);
            if (!below) problems.push(w + ': the panel is not below the queue table');
            if (process.env.CORAL_SCREENSHOT_DIR) { // the review's shots: the panel in view
                await ev(`document.querySelector('#queue-tab-body .queue-spread').scrollIntoView({ block: 'center' }); true`);
                await new Promise(r => setTimeout(r, 300)); // sleep-ok: the scroll settles
                require('node:fs').writeFileSync(`${process.env.CORAL_SCREENSHOT_DIR}/queue-spread-${w}.png`, Buffer.from((await Page.captureScreenshot({ format: 'png' })).data, 'base64'));
            }
        }
    } finally { await client.close(); }
    if (problems.length) { console.log('FAIL queue tab spread panel:\n - ' + problems.join('\n - ')); process.exitCode = 1; } else console.log('PASS queue tab spread panel: the boxes, the three results, below the table, 1280 and 390');
})().catch(e => { console.error(e); process.exitCode = 1; });
