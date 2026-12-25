// #26503: a failed Teams counts import is visible and the button recovers without reloading.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const { coralReady } = require('./helpers/wait');
const { safePaused } = require('./helpers/paused');
const { ranJs } = require('./helpers/bundle_files');
const BASE = require('./test_base').BASE;

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect({ phoneView: 'teams' });
    const { Fetch } = client;
    let requests = [];
    try {
        await Page.enable();
        await client.Network.enable(); await client.Network.setCacheDisabled({ cacheDisabled: true });
        await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD + `\nlocalStorage.setItem('coral-desktop-agent-view','teams'); localStorage.setItem('coral-teams-show-all','true'); localStorage.setItem('coral-phone-agents-view','teams');` });
        await Fetch.enable({ patterns: [{ urlPattern: '*team_activity.js*', requestStage: 'Request' }] });
        safePaused(client, async e => {
            requests.push(e.request.url);
            return requests.length === 1 ? Fetch.failRequest({ requestId: e.requestId, errorReason: 'Failed' }) : Fetch.continueRequest({ requestId: e.requestId });
        });
        for (const width of [1280, 390]) {
            requests = [];
            await Emulation.setDeviceMetricsOverride({ width, height: 844, deviceScaleFactor: 1, mobile: width === 390 });
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev);
            await ev(`(() => { const m = window.__m; m.agents = {}; m.add('Orchestrator', 'O', 2, { board_project: 'atlas', board_is_orchestrator: true }); T.state.liveSessions = Object.values(m.agents).map(a => m.entry(a)); T.render.renderLiveSessions(T.state.liveSessions); document.querySelector('#live-sessions-list')?.closest('.sidebar-section')?.classList.remove('collapsed'); return true; })()`);
            const host = width === 1280 ? '#live-sessions-list' : '#mobile-session-list';
            const action = 'desktop-teams-retry';
            await waitFor(`!!document.querySelector('${host} [data-on-click="${action}"]')?.getClientRects().length`, width + ' inline load error and Retry', 5000);
            assert.match(await ev(`document.querySelector('${host} [role="alert"]').textContent`), /Could not load team counts/);
            // A background redraw keeps the error without issuing another request.
            await ev(`T.render.renderLiveSessions(T.state.liveSessions); true`);
            assert.equal(requests.length, 1, width + ': one failed request until Retry');
            await ev(`document.querySelector('${host} [data-on-click="${action}"]').click(); true`);
            // A placeholder row appears synchronously, before the retry request reaches CDP.
            await waitFor(ranJs('team_activity.js'), width + ' counts module loaded after Retry');
            const row = '.desktop-team-row';
            await waitFor(`!!document.querySelector('${host} ${row}') && !document.querySelector('${host} [data-on-click="${action}"]')`, width + ' team row after Retry');
            assert.equal(requests.length, 2, width + ': Retry makes one request');
            assert.equal(new URL(requests[1]).searchParams.get('retry'), '1');
            assert.equal(await ev(`!!document.querySelector('${host} [data-on-click="${action}"]')`), false);
        }
        console.log('PASS desktop and phone show counts-load failure and Retry recovers in place');
    } finally { await client.close(); }
})().catch(e => { console.error(e); process.exitCode = 1; });
