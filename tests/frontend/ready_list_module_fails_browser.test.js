// window.__coralReady still comes when the list by status cannot load (task #24814): the first draw asks for status_groups.js and ready.js's 'liveList' is marked once the rows are
// drawn (task #24810). With the module's request failed, no redraw ever came and the page never reported ready. Here the request fails: the page must still become ready.
// Then the request is let through: a later render must ask again and draw the list (task #27259 cached a failed load; importOnce asks again under a new URL, #3116).
// The same for phone_cards.js at 390. Drives Chrome over CDP, one terminal agent launched through the API (an empty list never waits for the module).
'use strict';

process.env.CORAL_KEEP_START = '1';
const CDP = require('./helpers/cdp');
const BASE = require('./test_base').BASE;
const { coralReady, waitFor } = require('./helpers/wait');
const { safePaused } = require('./helpers/paused');
const { servingNames } = require('./helpers/bundle_files'); // the file that serves a module (task #27434)

(async () => {
    const client = await CDP({ port: Number(process.env.CDP_PORT || 9222) });
    const { Page, Runtime, Fetch, Network, Emulation } = client;
    const ev = async expression => {
        const r = await Runtime.evaluate({ expression, returnByValue: true, awaitPromise: true });
        if (r.exceptionDetails) throw new Error(JSON.stringify(r.exceptionDetails).slice(0, 400));
        return r.result.value;
    };
    const api = (method, path, body) => ev(`fetch(${JSON.stringify(path)}, { method: ${JSON.stringify(method)}, headers: { 'Content-Type': 'application/json' }, body: ${body === undefined ? 'undefined' : JSON.stringify(JSON.stringify(body))} })
        .then(async r => ({ status: r.status, data: await r.json().catch(() => null) }))`);
    const failures = [], check = (ok, what) => { if (!ok) failures.push(what); };
    let sid = null, name = null;
    try {
        await Page.enable(); await Network.enable(); const serving = await servingNames(); // the file that serves a module (task #27434)
        await Fetch.enable({ patterns: [...new Set([serving('status_groups.js'), serving('phone_cards.js')])].map(f => ({ urlPattern: `*/${f}*`, requestStage: 'Request' })) });
        let held = 0, fail = true;
        safePaused(client, e => {
            if (fail) { held++; Fetch.failRequest({ requestId: e.requestId, errorReason: 'Failed' }).catch(() => {}); } // the module's request fails
            else Fetch.continueRequest({ requestId: e.requestId }).catch(() => {});
        });
        // A later render (a redraw each poll) must load the module that failed before.
        const drawsLater = (mod, what) => waitFor(ev, `(async () => { const s = window.__coralStatic || '/static/'; (await import(s + 'list_hooks.js')).redrawLiveList(); return !!(await import(s + 'import_once.js')).loadedModule('./${mod}'); })()`, what, { soft: true });
        await Network.setCacheDisabled({ cacheDisabled: true });
        const loaded0 = Page.loadEventFired();
        await Page.navigate({ url: BASE + '/agents' }); await loaded0;
        const launch = await api('POST', '/api/sessions/launch', { working_dir: require('node:os').tmpdir(), agent_type: 'terminal', display_name: 'Ready module QA' });
        sid = launch.data && launch.data.session_id; name = launch.data && (launch.data.session_name || launch.data.name);
        check(launch.status === 200 && !!sid, 'a terminal launches: ' + JSON.stringify(launch.data).slice(0, 160));
        held = 0;
        const loaded = Page.loadEventFired();
        await Page.navigate({ url: BASE + '/agents' }); await loaded;
        await coralReady(ev);
        check(held > 0, 'the list module was asked for (and failed): ' + held);
        fail = false;
        check(await drawsLater('status_groups.js', 'status_groups.js loads at a later render'), 'a later render asks again for status_groups.js after its request failed');
        // 390: the phone cards module, first request failed.
        fail = true; held = 0;
        await Emulation.setDeviceMetricsOverride({ width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
        const loaded2 = Page.loadEventFired();
        await Page.navigate({ url: BASE + '/agents' }); await loaded2;
        await coralReady(ev);
        check(held > 0, 'phone_cards.js was asked for at 390 (and failed): ' + held);
        fail = false;
        check(await drawsLater('phone_cards.js', 'phone_cards.js loads at a later render'), 'a later render asks again for phone_cards.js after its request failed');
    } finally {
        try { if (sid) await api('POST', `/api/sessions/live/${encodeURIComponent(name)}/kill`, { agent_type: 'terminal', session_id: sid }); } catch { /* the page is gone */ }
        await client.close();
    }
    if (failures.length) { console.error(failures.join('\n')); process.exit(1); }
    console.log('ready_list_module_fails_browser: ok');
})().catch(e => { console.error(e); process.exit(1); });
