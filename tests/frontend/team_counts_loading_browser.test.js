// #26505: Teams rows remain available while the counts module is held in flight.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const { coralReady } = require('./helpers/wait');
const { safePaused } = require('./helpers/paused');
const BASE = require('./test_base').BASE;
(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect({ phoneView: 'teams' });
    const { Fetch } = client;
    let release, held = false;
    try {
        await Page.enable(); await client.Network.enable(); await client.Network.setCacheDisabled({ cacheDisabled: true });
        await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD + `\nlocalStorage.setItem('coral-desktop-agent-view','teams'); localStorage.setItem('coral-teams-show-all','true'); localStorage.setItem('coral-phone-agents-view','teams');` });
        await Fetch.enable({ patterns: [{ urlPattern: '*team_activity.js*', requestStage: 'Request' }] });
        safePaused(client, async e => {
            held = true;
            // Hold the module until the page assertions finish; no timed delay.
            await new Promise(resolve => { release = resolve; });
            await Fetch.continueRequest({ requestId: e.requestId });
        });
        const populate = async () => {
            await install(); await coralReady(ev);
            await ev(`(() => { const m = window.__m; m.agents = {}; m.add('Orchestrator', 'O', 2, { board_project: 'atlas', board_is_orchestrator: true }); T.state.liveSessions = Object.values(m.agents).map(a => m.entry(a)); T.render.renderLiveSessions(T.state.liveSessions); document.querySelector('#live-sessions-list')?.closest('.sidebar-section')?.classList.remove('collapsed'); return true; })()`);
        };
        for (const width of [1280, 390]) {
            held = false; release = null;
            await Emulation.setDeviceMetricsOverride({ width, height: 844, deviceScaleFactor: 1, mobile: width === 390 });
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await populate();
            const host = width === 1280 ? '#live-sessions-list' : '#mobile-agent-list';
            const row = width === 1280 ? '.desktop-team-row' : '.phone-team-row';
            await waitFor(`!!document.querySelector('${host} ${row}')?.getClientRects().length`, width + ' rows while counts request is held', 5000);
            assert.equal(held, true, width + ': request is still in flight');
            assert.match(await ev(`document.querySelector('${host} ${row}').textContent`), /atlas.*Loading counts/s);
            release(); release = null;
            await waitFor(`!!document.querySelector('${host} ${row}')?.textContent.match(/working|Idle|asleep|needs you/) && !document.querySelector('${host} ${row}')?.textContent.includes('Loading counts')`, width + ' counts replace the placeholder');
        }
        await Fetch.disable();
        await Emulation.setDeviceMetricsOverride({ width: 1280, height: 844, deviceScaleFactor: 1, mobile: false });
        await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await populate();
        await waitFor(`!!document.querySelector('.desktop-team-pulse')?.textContent.match(/working|Idle|asleep|needs you/)`, 'normal-load counts');
        const timing = await ev(`performance.getEntriesByType('resource').filter(e => e.name.includes('/team_activity.js')).map(e => ({duration:e.duration, start:e.startTime, end:e.responseEnd}))`);
        console.log('Normal unblocked helper resource timing (ms):', timing);
        if (process.env.CORAL_MEASUREMENTS_FILE) require('node:fs').writeFileSync(process.env.CORAL_MEASUREMENTS_FILE, JSON.stringify(timing));
        console.log('PASS Teams rows are visible while counts load at 1280 and 390');
    } finally { if (release) release(); await client.close(); }
})().catch(e => { console.error(e); process.exitCode = 1; });
