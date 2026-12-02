// #23719: completion counts disclose the actual work, using source-bound Inbox rows.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const { coralReady } = require('./helpers/wait');
const { safePaused } = require('./helpers/paused');
const BASE = require('./test_base').BASE;
(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const { Network, Fetch } = client;
    const S = `(window.__coralStatic || '/static/')`;
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        await Emulation.setDeviceMetricsOverride({ width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
        await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev, 'startup', 'liveList', 'settings');
        await ev(`(async () => {
            const original = window.fetch.bind(window); window.__awayReads = 0;
            window.fetch = (u, o) => /\\/api\\/away/.test(String(u?.url || u)) ? (window.__awayReads++, Promise.resolve(new Response(JSON.stringify({ tasks_done: 21, goals_done: 1, tasks: [{ id: 901, title: '<img src=x onerror=alert(1)> Done work', board_id: 'alpha', at: new Date().toISOString() }], goals: [{ id: 902, title: 'Ship the release', board_id: 'beta', at: new Date().toISOString() }] }), { headers: { 'content-type': 'application/json' } }))) : original(u, o);
            const { state } = await import(${S} + 'state.js'); state.settings = { ...state.settings, inbox_away: 'true' }; state.liveSessions = [];
            window.__awaySlot = document.createElement('div'); window.__awaySlot.style.margin = '16px'; document.body.replaceChildren(window.__awaySlot);
            const now = Date.now; window.__awayOffset = 0; Date.now = () => now() + window.__awayOffset;
            const m = await import(${S} + 'inbox_away.js'); m.mountAway(window.__awaySlot, false);
            document.dispatchEvent(new Event('pointerdown')); window.__awayOffset = 12 * 60000; document.dispatchEvent(new Event('pointerdown'));
        })()`);
        await waitFor(`!!document.querySelector('.inbox-away')`, 'away banner', 8000);
        assert.equal(await ev(`!!document.querySelector('.inbox-away-expand')`), true, 'completion count expands its details');
        assert.equal(await ev(`document.querySelector('.inbox-away-expand').getAttribute('aria-expanded')`), 'false');
        await ev(`document.querySelector('.inbox-away-expand').click()`);
        await waitFor(`document.querySelectorAll('.inbox-away .ir-row').length === 2`, 'shared completion rows', 8000);
        const details = await ev(`({ rows: [...document.querySelectorAll('.inbox-away .ir-row')].map(r => ({ title: r.querySelector('.ir-name').textContent, href: r.querySelector('.ir-name').getAttribute('href'), team: r.querySelector('.ir-team').textContent, time: r.querySelector('time').dateTime })), images: document.querySelectorAll('.inbox-away img').length, note: document.querySelector('.inbox-away-limit')?.textContent })`);
        assert.equal(details.images, 0); assert.match(details.rows[0].title + details.rows[1].title, /<img src=x/);
        assert.ok(details.rows.every(r => r.href && r.team && r.time));
        assert.match(details.rows.find(r => r.title.includes('Done work')).href, /901/);
        assert.match(details.rows.find(r => r.title.includes('Ship')).href, /902/);
        assert.match(details.note, /2 of 22/);
        await ev(`(async () => { const m = await import(${S} + 'inbox_away.js'); m.mountAway(window.__awaySlot, false); })()`);
        await waitFor(`document.querySelectorAll('.inbox-away .ir-row').length === 2`, 'expanded state survives redraw');
        assert.equal(await ev(`window.__awayReads`), 1);
        for (const width of [1280, 390]) for (const theme of ['dark', 'light']) {
            await Emulation.setDeviceMetricsOverride({ width, height: 800, deviceScaleFactor: 1, mobile: width === 390 });
            await ev(`document.documentElement.setAttribute('data-theme', '${theme}'); document.documentElement.style.setProperty('--transition-fast', '0s'); true`);
            await waitFor(`getComputedStyle(document.querySelector('.inbox-away-expand')).color === getComputedStyle(document.querySelector('.inbox-away strong')).color`, 'theme colors settle');
            assert.ok(await ev(`document.documentElement.scrollWidth <= document.documentElement.clientWidth`), 'no horizontal overflow');
            const dir = process.env.CORAL_SCREENSHOT_DIR;
            if (dir) { const fs = require('node:fs'); fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(`${dir}/away-${width}-${theme}.png`, Buffer.from((await Page.captureScreenshot({ format: 'png' })).data, 'base64')); }
        }
        await ev(`document.querySelector('.inbox-away-dismiss').click()`);
        assert.equal(await ev(`!!document.querySelector('.inbox-away')`), false);
        // A real Hub boot with overlapping task/team IDs on two owned computers.
        const A = '0b1e2c3d-0000-4000-8000-00000000000a', B = '0b1e2c3d-0000-4000-8000-00000000000b';
        await Network.enable(); await Network.setBypassServiceWorker({ bypass: true });
        await Fetch.enable({ patterns: [{ urlPattern: '*', resourceType: 'Document', requestStage: 'Response' }, { urlPattern: '*/auth/session', requestStage: 'Request' }] });
        safePaused(client, async e => {
            if (e.request.url.endsWith('/auth/session')) return Fetch.fulfillRequest({ requestId: e.requestId, responseCode: 200, responseHeaders: [{ name: 'Content-Type', value: 'application/json' }], body: Buffer.from(JSON.stringify({ authenticated: true, email: 'qa@example.com', csrf: 'qa-csrf' })).toString('base64') });
            if (e.responseStatusCode !== 200) return Fetch.continueRequest({ requestId: e.requestId });
            const { body, base64Encoded } = await Fetch.getResponseBody({ requestId: e.requestId });
            const html = (base64Encoded ? Buffer.from(body, 'base64').toString('utf8') : body).replace(/"mode":\s*"local"/, '"mode":"cloud"');
            return Fetch.fulfillRequest({ requestId: e.requestId, responseCode: 200, responseHeaders: (e.responseHeaders || []).filter(h => !/^content-length$/i.test(h.name)), body: Buffer.from(html).toString('base64') });
        });
        await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); // the Hub page does not signal __coralReady (team_presets_hub_browser does not wait for it)
        assert.equal(await ev(`JSON.parse(document.getElementById('coral-boot').textContent).mode`), 'cloud', 'the page believes it is on the Hub');
        await waitFor(`typeof window.__coralStatic !== 'undefined' || !!document.body`, 'the page', 10000);
        await ev(`(async () => {
            const { state } = await import(${S} + 'state.js'); state.servers = [{ id: 'local', status: 'online' }, ...['${A}', '${B}'].map(id => ({ id, name: id === '${A}' ? 'Computer A' : 'Computer B', owner: true, status: 'online', effective_mode: 'view' }))]; state.liveSessions = []; state.settings = { ...state.settings, inbox_away: 'true' };
            const original = window.fetch.bind(window); window.__awayReads = [];
            window.fetch = (u,o) => { const url = String(u?.url || u); if (!/\\/api\\/away/.test(url)) return original(u,o); window.__awayReads.push(url); return Promise.resolve(new Response(JSON.stringify({ tasks_done: 20, goals_done: 0, tasks: Array.from({length:20}, (_,i) => ({id:i+1, board_id:'same-team', title:'Finished '+i, at:new Date(Date.now()-i*1000).toISOString()})), goals:[] }), {headers:{'content-type':'application/json'}})); };
            window.__awaySlot = document.createElement('div'); document.body.replaceChildren(window.__awaySlot);
            const now=Date.now; let offset=0; Date.now=()=>now()+offset; const m=await import(${S}+'inbox_away.js'); m.mountAway(window.__awaySlot,false); document.dispatchEvent(new Event('pointerdown')); offset=600000; document.dispatchEvent(new Event('pointerdown'));
        })()`);
        await waitFor(`!!document.querySelector('.inbox-away-expand')`, 'merged Hub completions');
        await ev(`document.querySelector('.inbox-away-expand').click()`);
        assert.equal(await ev(`document.querySelectorAll('.inbox-away .ir-row').length`), 20, 'combined list is bounded');
        const merged = await ev(`({ text: document.querySelector('.inbox-away-text').textContent, links: [...document.querySelectorAll('.inbox-away .ir-name')].map(a=>a.href), reads: window.__awayReads })`);
        assert.match(merged.text, /40 tasks done/); assert.equal(merged.reads.length, 2);
        assert.ok(merged.links.some(h=>h.includes(A)) && merged.links.some(h=>h.includes(B)), 'same task IDs retain their computer');
        await ev(`(async()=>{const {state}=await import(${S}+'state.js'); state.settings.inbox_away='false'; (await import(${S}+'inbox_away.js')).mountAway(window.__awaySlot,false)})()`);
        assert.equal(await ev(`!!document.querySelector('.inbox-away')`), false, 'setting disables details too');
        console.log('PASS completion list, safe titles, task/goal links, redraw, Dismiss and both widths/themes');
    } finally { await client.close(); }
})().catch(e => { console.error(e); process.exitCode = 1; });
