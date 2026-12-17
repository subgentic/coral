// window.__coralReady means the agent list is on screen (task #24810): the list by status is a module the first draw asks for (render.js), and a draw that came before it
// returned with no rows while 'liveList' was already marked, so a page that was "ready" had an empty list for a moment and a click on an agent's row found nothing (the null click at
// routes_browser line 147 in the v2.1.30 gate). Here the module's request is held for 1.5 s: the page must not be ready before the agent's row is drawn.
// Drives Chrome over CDP, one mock-free terminal agent launched through the API.
'use strict';

process.env.CORAL_KEEP_START = '1';
const CDP = require('./helpers/cdp');
const BASE = require('./test_base').BASE;
const { coralReady } = require('./helpers/wait');
const { safePaused } = require('./helpers/paused');
const { servingNames } = require('./helpers/bundle_files'); // the file that serves a module (task #27434)

(async () => {
    const client = await CDP({ port: Number(process.env.CDP_PORT || 9222) });
    const { Page, Runtime, Fetch, Network } = client;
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
        await Page.enable(); await Network.enable(); await Fetch.enable({ patterns: [{ urlPattern: `*/${(await servingNames())('status_groups.js')}*`, requestStage: 'Request' }, { urlPattern: '*/api/sessions/live?*', requestStage: 'Request' }] });
        let held = 0;
        safePaused(client, e => { held++; setTimeout(() => Fetch.continueRequest({ requestId: e.requestId }).catch(() => {}), e.request.url.includes('/api/') ? 1000 : 1500); }); // the module arrives 1.5 s late, the first list 1 s late (a render before it, empty, must not make the page ready)
        await Network.setCacheDisabled({ cacheDisabled: true });
        const loaded0 = Page.loadEventFired();
        await Page.navigate({ url: BASE + '/agents' }); await loaded0;
        const launch = await api('POST', '/api/sessions/launch', { working_dir: require('node:os').tmpdir(), agent_type: 'terminal', display_name: 'Ready rows QA' });
        sid = launch.data && launch.data.session_id; name = launch.data && (launch.data.session_name || launch.data.name);
        check(launch.status === 200 && !!sid, 'a terminal launches: ' + JSON.stringify(launch.data).slice(0, 160));
        held = 0;
        const loaded = Page.loadEventFired();
        await Page.navigate({ url: BASE + '/agents' }); await loaded;
        await coralReady(ev);
        const row = await ev(`!!document.querySelector('#live-sessions-list [data-session-id="${sid}"]')`);
        check(held > 1, 'the list module was asked for (and held): ' + held);
        check(row === true, "the agent's row is drawn when the page is ready");
    } finally {
        try { if (sid) await api('POST', `/api/sessions/live/${encodeURIComponent(name)}/kill`, { agent_type: 'terminal', session_id: sid }); } catch { /* the page is gone */ }
        await client.close();
    }
    if (failures.length) { console.error(failures.join('\n')); process.exit(1); }
    console.log('ready_rows_drawn_browser: ok');
})().catch(e => { console.error(e); process.exit(1); });
