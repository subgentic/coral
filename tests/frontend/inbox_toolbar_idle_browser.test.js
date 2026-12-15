// cdp-timeout: 150
// #26785: unchanged live refreshes must not detach the focused tab or rebuild the toolbar.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const { coralReady, framesJs } = require('./helpers/wait');
const { BASE } = require('./test_base');

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const failures = [];
    try {
        await Page.enable();
        await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        for (const width of [1280, 390]) {
            await Emulation.setDeviceMetricsOverride({ width, height: 900, deviceScaleFactor: 1, mobile: width === 390 });
            await Emulation.setTouchEmulationEnabled({ enabled: width === 390 });
            await Page.navigate({ url: BASE + '/' });
            await Page.loadEventFired();
            await install();
            await coralReady(ev, 'startup', 'liveList', 'liveListLoaded', 'settings');
            await ev("window.switchNavTab('hub-inbox'); true");
            for (const folder of ['needs', 'artifacts']) {
                await ev(`import((window.__coralStatic || '/static/') + 'inbox_sidebar.js').then(m => m.openInboxGroup('${folder}')).then(() => true)`);
                const selector = '#group-table-view .list-bar-search-row ' + (folder === 'needs' ? '[data-needs-tab="you"]' : '.page-header-actions');
                await waitFor(`!!document.querySelector('${selector}')`, folder + ' toolbar', 15000);
                await ev(framesJs(10));
                const result = await ev(`(async () => {
                    const { refreshGroupTable } = await import((window.__coralStatic || '/static/') + 'sidebar_groups.js');
                    const target = document.querySelector('${selector}'), row = target.closest('.list-bar-search-row');
                    const tab = row.querySelector('[data-needs-tab="you"]');
                    tab?.focus();
                    let lost = !!tab && document.activeElement !== tab, batches = 0, refreshes = 0;
                    tab?.addEventListener('blur', () => { lost = true; }, { once: true });
                    const changed = new Set();
                    const observer = new MutationObserver(records => {
                        batches++;
                        for (const r of records) for (const n of [...r.addedNodes, ...r.removedNodes]) changed.add(n.className || r.target.className);
                    });
                    observer.observe(row, { childList: true, subtree: true });
                    const timer = setInterval(() => { refreshGroupTable('hub-inbox'); refreshes++; }, 500);
                    await new Promise(resolve => setTimeout(resolve, 20000)); // sleep-ok: measure 20 seconds of idle live refreshes per folder and width (#26785)
                    clearInterval(timer);
                    observer.disconnect();
                    return { batches, refreshes, changed: [...changed], connected: target.isConnected, lost: lost || (!!tab && document.activeElement !== tab) };
                })()`);
                console.log(width, folder, JSON.stringify(result));
                if (!result.refreshes || result.batches || result.lost || !result.connected) failures.push({ width, folder, ...result });
            }
        }
        assert.deepEqual(failures, []);
    } finally { await client.close(); }
})().catch(err => { console.error(err); process.exitCode = 1; });
