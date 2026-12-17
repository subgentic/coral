// Task #26936 (the Operator on v2.1.49: "I'm seeing the approve not always close the review window"): Approve in a review window closes it within 300 ms of the server's answer, for a one-version file and a
// six-version file, at 1280 and 390 (was approve_closes_window_browser, task #27570). And (the Operator: "it takes a while to be removed from the row after being approved"): the approved file's Needs you row is gone within 300 ms of Approve from the row's own More menu, with the real
// pointer resting on the row (the case where the list held its redraw for about 2 s) and with it elsewhere, for a one-version and a six-version file, at 1280 and 390, with no wait for a list refetch.
const { connect } = require('./agent_view_harness');
const { removeBoards, killSessions } = require('./helpers/board_cleanup');
const BASE = require('./test_base').BASE;
const { coralReady } = require('./helpers/wait');
const makeProbe = require('./helpers/approve_probe');

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const B = 'ap-' + Date.now().toString(36), failures = [];
    const check = require('./helpers/browser_check')(failures);
    const api = (method, path, body) => ev(`fetch(${JSON.stringify(path)}, { method: ${JSON.stringify(method)}, headers: { 'Content-Type': 'application/json' }, body: ${body === undefined ? 'undefined' : JSON.stringify(JSON.stringify(body))} }).then(async r => ({ status: r.status, body: await r.json().catch(() => null) }))`);
    let probe = null;
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        for (const [w, h, mobile] of [[1280, 800, false], [390, 844, true]]) {
            await Emulation.setDeviceMetricsOverride({ width: w, height: h, deviceScaleFactor: 1, mobile }); await Emulation.setTouchEmulationEnabled({ enabled: mobile });
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev, 'startup', 'liveList', 'liveListLoaded', 'settings');
            if (!probe) probe = await makeProbe({ client, ev, waitFor, B, api });
            await probe.install();
            // the review window closes (was approve_closes_window_browser, merged here: the same probe and widths, task #27570)
            for (const kind of ["md", "v6"]) for (let i = 0; i < 2; i++) {
                const r = await probe.run({ kind, mode: "viewer", tag: w + "-" + i });
                check(r.server >= 0 && r.viewer >= 0 && r.viewer <= 300, `${w} ${kind} #${i}: the review window closes within 300 ms of Approve (server answered in ${r.server} ms, window closed in ${r.viewer} ms; -1 = never)`);
            }
            // the row leaves Needs you
            for (const kind of ["md", "v6"]) for (const mode of ["row-on", "row-off"]) {
                const r = await probe.run({ kind, mode, tag: w });
                check(r.server >= 0 && r.row >= 0 && r.row <= 300, `${w} ${kind} ${mode}: the row leaves Needs you within 300 ms of Approve (server answered in ${r.server} ms, row gone in ${r.row} ms; -1 = never)`);
            }
        }
    } finally {
        if (probe) await killSessions(ev, [{ id: probe.sid, name: probe.sname, type: 'terminal' }]).catch(() => {});
        await removeBoards(ev, [B]).catch(() => {}); await client.close();
    }
    if (failures.length) { console.error(failures.join('\n')); process.exit(1); }
    console.log('PASS');
})().catch(e => { console.error(e); process.exit(1); });
