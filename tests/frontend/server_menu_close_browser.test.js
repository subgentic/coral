// #27527: closing a computer menu must survive a redraw before native toggle fires.
// Exercise the real delegated handlers and row markup in the same turn as redraw.
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;
const { coralReady } = require('./helpers/wait');
(async () => {
    const { client, Page, Emulation, ev, PRELOAD, install } = await connect();
    try {
        await Page.enable();
        await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        for (const width of [1280, 390]) {
            await Emulation.setDeviceMetricsOverride({ width, height: 844, deviceScaleFactor: 1, mobile: width === 390 });
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install();
            await coralReady(ev, 'startup', 'liveList', 'liveListLoaded', 'settings');
            const results = await ev(`(async () => {
                const root = window.__coralStatic || '/static/';
                const { _openServerDetails: open } = await import(root + 'server_rows.js');
                const { serverGroupHeaderHtml: html } = await import(root + 'server_status.js');
                const host = document.createElement('ul'); document.body.append(host);
                const id = 'close-race-27527';
                const redraw = () => host.innerHTML = html({ id, label: 'Test computer', status: 'online' }, 0, false, open.has(id));
                const results = [];
                const oldLaunch = window.showLaunchModal, oldSelect = window._selectLaunchType;
                window.showLaunchModal = () => {}; window._selectLaunchType = () => {};
                try {
                    for (const kind of ['outside', 'escape', 'launch']) {
                        open.add(id); redraw();
                        // Let the initial open notification settle. The close and redraw below stay in one turn.
                        await new Promise(resolve => setTimeout(resolve, 30));
                        const menu = host.querySelector('details');
                        if (kind === 'outside') document.body.click();
                        if (kind === 'escape') menu.querySelector('summary').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
                        if (kind === 'launch') { const button = menu.querySelector('[data-server-launch="agent"]'); button.disabled = false; button.click(); }
                        const closedBeforeRedraw = !menu.open;
                        redraw();
                        results.push({ kind, closedBeforeRedraw, closedAfterRedraw: !host.querySelector('details').open });
                        await new Promise(resolve => setTimeout(resolve, 30));
                    }
                } finally { window.showLaunchModal = oldLaunch; window._selectLaunchType = oldSelect; open.delete(id); host.remove(); }
                return results;
            })()`);
            for (const result of results) if (!result.closedBeforeRedraw || !result.closedAfterRedraw) throw new Error(`${width}px menu close: ${JSON.stringify(result)}`);
        }
        console.log('server_menu_close: outside click, Escape and launch stay closed through same-turn redraw at 1280/390');
    } finally { await client.close(); }
})().catch(error => { console.error(error); process.exit(1); });
