// Task #26936 (the Operator: "Opening a review seems to show several different modals before the final one"): opening a review mounts exactly one review window and no interim modal: no dialog element
// besides #artifact-viewer is added, and the window takes its final shape at once (at most one shape change of #artifact-viewer from click to settled; before it changed 4-5 times), at 1280 and 390.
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
            for (const kind of ["md", "v6"]) {
                const r = await probe.run({ kind, mode: "viewer", tag: w });
                const others = r.opened.dialogs.filter(d => !/artifact-viewer/.test(d));
                check(others.length === 0, `${w} ${kind}: no interim modal mounts while a review opens (saw: ${others.join(" | ")})`);
                check(r.opened.dialogs.length <= 1, `${w} ${kind}: exactly one review window mounts (saw ${r.opened.dialogs.length})`);
                check(r.opened.shapes <= 1, `${w} ${kind}: the review window opens in its final shape (it changed shape ${r.opened.shapes} times)`);
            }
        }
    } finally {
        if (probe) await killSessions(ev, [{ id: probe.sid, name: probe.sname, type: 'terminal' }]).catch(() => {});
        await removeBoards(ev, [B]).catch(() => {}); await client.close();
    }
    if (failures.length) { console.error(failures.join('\n')); process.exit(1); }
    console.log('PASS');
})().catch(e => { console.error(e); process.exit(1); });
