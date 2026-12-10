// Needs you's first open costs about what its later opens cost (task #25542). With 300 waiting questions the first open took 3x a later one: each answer that came in (the questions, the goals,
// a review total of 0, then the toolbar's fold state, which the drawn rows themselves changed) drew all 300 rows again, and two readers of the layout (Collapse all's place beside Filters, a
// phone's page heading) laid the half-built list out on every step. Now the rows are built once and the layout is read once a frame. The suite opens Needs you from Agents, then leaves and comes
// back four times, at 1280 and 390, and checks Chrome's own counters (not a clock, so the same on a slow computer): the first open builds the rows once and keeps the main thread busy no more
// than twice as long as a later open.
const { connect } = require('./agent_view_harness');
const { coralReady, waitFor } = require('./helpers/wait');
const BASE = require('./test_base').BASE;
const N = 300, LATER = 4;

const SEED = `(() => { const now = Date.now(), ago = n => new Date(now - n * 60000).toISOString();
    const boards = ['Shop site', 'Docs', 'Infra'], askers = ['Frontend Dev', 'Designer', 'Writer', 'Orchestrator', 'QA', 'Lead Developer'];
    window.__asks = Array.from({ length: ${N} }, (_, i) => ({ id: 1000 + i, kind: 'ask', board: boards[i % 3], asker: askers[i % askers.length], text: '@Operator Question number ' + i + ': should we keep the ' + ['blue', 'green', 'grey'][i % 3] + ' button on the checkout page, or move it under the total?', at: ago(i * 7 + 1), goal_id: i % 4 ? 40 + (i % 5) : undefined, goal_title: i % 4 ? 'Goal ' + (i % 5) : undefined }));
    const goals = [0, 1, 2, 3, 4].map(k => ({ id: 40 + k, board_id: boards[k % 3], title: 'Goal ' + k, state: 'active', updated_at: ago(k) }));
    const orig = window.fetch.bind(window), json = b => Promise.resolve(new Response(JSON.stringify(b), { status: 200, headers: { 'Content-Type': 'application/json' } }));
    window.__inflight = 0;
    window.fetch = (u, o) => { const p = String(u); if (p === '/api/operator-asks' || p.startsWith('/api/operator-asks?')) return json(window.__asks);
        if (/\\/api\\/goals(?:\\?|$)/.test(p)) return json({ goals });
        window.__inflight++; return orig(u, o).finally(() => window.__inflight--); };
    window.__lastMut = performance.now(); window.__built = 0; new MutationObserver(rs => { window.__lastMut = performance.now(); for (const r of rs) for (const x of r.addedNodes) if (x.nodeType === 1) window.__built += (x.matches('.nl-row') ? 1 : 0) + x.querySelectorAll('.nl-row').length; }).observe(document.body, { childList: true, subtree: true, attributes: true, characterData: true });
    return true; })()`;
// quiet: nothing changed on the page for 300 ms and no request is out (the list's own reads included)
const QUIET = `new Promise(r => { const t0 = performance.now(); const tick = () => (performance.now() - window.__lastMut > 300 && window.__inflight === 0) || performance.now() - t0 > 20000 ? r(true) : setTimeout(tick, 50); tick(); })`; // sleep-ok: 50 ms poll of the page's own quiet

(async () => {
    const { client, Page, Emulation, ev } = await connect();
    const { Performance } = client;
    const metrics = async () => Object.fromEntries((await Performance.getMetrics()).metrics.map(m => [m.name, m.value]));
    const fails = [];
    try {
        await Page.enable(); await Performance.enable();
        for (const w of [1280, 390]) {
            const mobile = w < 600, at = `${w}px`;
            await Emulation.setDeviceMetricsOverride({ width: w, height: mobile ? 844 : 900, deviceScaleFactor: 1, mobile }); await Emulation.setTouchEmulationEnabled({ enabled: mobile });
            await Page.navigate({ url: BASE + '/agents' }); await Page.loadEventFired(); await coralReady(ev);
            await ev(`(() => { ['coral.inbox.tab', 'coral-inbox-group-mode', 'coral-inbox-group-review-goal', 'coral-inbox-needs-filters'].forEach(k => localStorage.removeItem(k)); return true; })()`);
            await ev(SEED); await ev(QUIET);
            const open = async () => {
                const m0 = await metrics();
                await ev(`(window.__built = 0, window.switchNavTab('hub-inbox'), true)`);
                await waitFor(ev, `document.querySelectorAll('#group-table-view .needs-ledger .nl-row').length > 0`, `${at}: Needs you draws its questions`, { timeout: 20000 });
                await ev(QUIET);
                const m1 = await metrics();
                return { task: Math.round((m1.TaskDuration - m0.TaskDuration) * 1000), layouts: m1.LayoutCount - m0.LayoutCount, built: await ev('window.__built') };
            };
            const first = await open(), later = [];
            for (let i = 0; i < LATER; i++) { await ev(`(window.switchNavTab('agents'), true)`); await ev(QUIET); later.push(await open()); }
            const med = k => later.map(x => x[k]).sort((a, b) => a - b)[Math.floor(LATER / 2)];
            console.log(`${at}: first open ${JSON.stringify(first)}; later opens: ${JSON.stringify(later)}`);
            // the rows are built once: every answer that came in drew all of them again (900 rows built for 300 questions)
            if (first.built > N) fails.push(`${at}: the first open built ${first.built} rows for ${N} questions: the list was drawn again as its reads came in`);
            // and the open costs the main thread no more than twice a later one, which has its rows already
            const cap = 2 * med('task') + 100;
            if (first.task > cap) fails.push(`${at}: the first open kept the main thread busy ${first.task} ms, a later open ${med('task')} ms (at most ${cap})`);
        }
    } finally { await client.close(); }
    if (fails.length) { console.error('FAIL needs_first_open:\n  ' + fails.join('\n  ')); process.exit(1); }
    console.log('PASS needs_first_open: the first open of Needs you builds its rows once and costs at most twice a later open, at 1280 and 390');
})().catch(e => { console.error(e); process.exit(1); });
