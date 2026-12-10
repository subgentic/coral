// Task #25487 (coral-hub #21947, Hub beta security): a computer's "Require a trusted device for Hub actions" switch shows on the Computers list and on a computer's page, not only in that computer's own
// Settings. The state is the computer's GET /api/device-keys/list require_trusted_device: On or Off only for a real boolean; a missing field, a field that is not a boolean, a refusal (403), an error
// (500, a network failure) and an offline computer are "Unavailable", never Off. The same cell on every row kind: this computer and a remote one on a self-hosted hub, and a Hub-linked one on Coral Hub;
// at 1280 and 390 px, nothing scrolls sideways.
// Drives Chrome over CDP through agent_view_harness.js; run with run_cdp_suites.mjs.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { connect } = require('./agent_view_harness');
const { coralReady, nextFrame } = require('./helpers/wait');
const { setupHubWorld } = require('./helpers/hub_world');
const BASE = require('./test_base').BASE;

// Each answer a computer may give, and what the cell must say.
const CASES = [
    ['true', { status: 200, body: { devices: [], require_trusted_device: true } }, 'On'],
    ['false', { status: 200, body: { devices: [], require_trusted_device: false } }, 'Off'],
    ['missing', { status: 200, body: { devices: [] } }, 'Unavailable'],
    ['not a boolean', { status: 200, body: { devices: [], require_trusted_device: 'false' } }, 'Unavailable'],
    ['refused', { status: 403, body: { error: 'owner only' } }, 'Unavailable'],
    ['error', { status: 500, body: {} }, 'Unavailable'],
    ['network failure', { fail: true }, 'Unavailable'],
];

// The stub: /api/device-keys/list (this computer) and /api/remote/<id>/api/device-keys/list answer window.__signed[<id or local>]; each read is counted in window.__signedCalls.
const STUB = `(() => { const inner = window.fetch; window.__signed = {}; window.__signedCalls = []; window.fetch = (u, o = {}) => { const p = new URL(String(u), location.origin).pathname;
    const m = /^(?:\\/api\\/remote\\/([^/]+))?\\/api\\/device-keys\\/list$/.exec(p);
    if (m) { const id = m[1] || 'local'; window.__signedCalls.push(id); const a = window.__signed[id] || { status: 200, body: {} };
        if (a.fail) return Promise.reject(new TypeError('Failed to fetch'));
        return Promise.resolve(new Response(JSON.stringify(a.body), { status: a.status, headers: { 'content-type': 'application/json' } })); }
    const json = b => Promise.resolve(new Response(JSON.stringify(b), { status: 200, headers: { 'content-type': 'application/json' } }));
    if (window.__stubLocal && p === '/api/servers' && (o.method || 'GET') === 'GET') return json(window.__servers || []);
    if (window.__stubLocal && p === '/api/health') return json({ status: 'ok', hub: true, version: '2.1.38' });
    return inner(u, o); }; })();`;

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const shot = async name => { const d = process.env.CORAL_SCREENSHOT_DIR; if (!d) return; fs.mkdirSync(d, { recursive: true }); await nextFrame(ev); fs.writeFileSync(`${d}/${name}.png`, Buffer.from((await Page.captureScreenshot({ format: 'png' })).data, 'base64')); };
    const cell = (row, ...ids) => ev(`(() => { const out = {}; for (const id of ${JSON.stringify(ids)}) { const e = document.querySelector('#server-row-' + id + ' ${row}'); out[id] = e ? { text: e.textContent, state: e.dataset.signedDevices, title: e.title } : null; } return out; })()`);
    const forget = ids => ev(`(async () => { try { const m = await import((window.__coralStatic || '/static/') + 'signed_devices.js'); for (const id of ${JSON.stringify(ids)}) m.forgetSignedDevices(id); } catch { /* before task #25487 there is no such module: the red run still draws the list */ } return true; })()`);
    const answer = (ids, a) => ev(`(() => { for (const id of ${JSON.stringify(ids)}) window.__signed[id] = ${JSON.stringify(a)}; return true; })()`);
    const overflow = () => ev(`document.documentElement.scrollWidth - document.documentElement.clientWidth`);
    const header = () => ev(`[...document.querySelectorAll('#servers-view th')].some(th => /Trusted device required/.test(th.textContent))`);
    let checks = 0;
    try {
        await Page.enable();
        await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        await Page.addScriptToEvaluateOnNewDocument({ source: STUB });

        // ── A self-hosted hub: this computer and two remotes (r1 online, r2 not answering) ──
        const SERVERS = [{ id: 'local', label: 'studio', local: true, status: 'online' }, { id: 'r1', label: 'lab-mac', url: 'http://10.0.0.11:8420', status: 'online' }, { id: 'r2', label: 'lab-pc', url: 'http://10.0.0.12:8420', status: 'unreachable' }];
        const redrawLocal = () => ev(`(async () => { const m = await import((window.__coralStatic || '/static/') + 'servers.js'); await m.renderServersInto(document.getElementById('servers-tab-body')); return true; })()`);
        const failed = []; // each world runs to its end on its own, so a failure in one still leaves the other's pictures
        for (const [w, mobile] of [[1280, false], [390, true]]) { try {
            await Emulation.setDeviceMetricsOverride({ width: w, height: 900, deviceScaleFactor: 1, mobile }); await Emulation.setTouchEmulationEnabled({ enabled: mobile });
            const loaded = Page.loadEventFired(); await Page.navigate({ url: BASE + '/' }); await loaded; await install();
            await coralReady(ev);
            await ev(`(async () => { window.__stubLocal = true; window.__servers = ${JSON.stringify(SERVERS)}; const base = (window.__coralStatic || '/static/');
                const s = await import(base + 'state.js'); s.state.hub = true; s.state.servers = window.__servers; const t = await import(base + 'servers_tab.js'); t.updateServersTabVisibility(); return true; })()`);
            for (const [name, a, want] of CASES) {
                await answer(['local', 'r1'], a); await forget(['local', 'r1', 'r2']);
                await ev(`window.__signedCalls = []; true`);
                if (name === 'true') { await ev(`window.switchNavTab('servers'); true`); await waitFor(`!!document.querySelector('#server-row-r1')`, 'the list'); await shot(`local-list-${w}`); } else await redrawLocal();
                await waitFor(`['local', 'r1', 'r2'].every(id => { const e = document.querySelector('#server-row-' + id + ' .signed-devices'); return e && e.dataset.signedDevices !== 'checking'; })`, `${w}px ${name}: the cells settle`);
                const got = await cell('.signed-devices', 'local', 'r1', 'r2');
                assert.equal(got.local.text, want, `${w}px ${name}: this computer's row says ${want}: ${JSON.stringify(got.local)}`);
                assert.equal(got.r1.text, want, `${w}px ${name}: a remote's row says ${want}: ${JSON.stringify(got.r1)}`);
                assert.equal(got.r2.text, 'Unavailable', `${w}px ${name}: a computer that does not answer is Unavailable, never Off`);
                assert.ok(got.local.title.length > 20 && got.r1.title === got.local.title, 'the word has its sentence as a tooltip, the same on both rows');
                const calls = await ev(`window.__signedCalls.slice().sort()`);
                assert.deepEqual(calls, ['local', 'r1'], `${w}px ${name}: this computer and the online remote are read once each; the offline one is not asked`);
                checks += 5;
                if (name === 'true') {
                    assert.ok(await header(), `${w}px: the list has the Trusted device required column`);
                    assert.ok(await overflow() <= 1, `${w}px: nothing scrolls sideways`);
                    await redrawLocal(); await redrawLocal();
                    assert.equal(await ev(`window.__signedCalls.length`), 2, `${w}px: the list's redraws reuse the read`);
                    checks += 3;
                }
            }
            // A remote's page: the fact, read again when the page opens.
            await answer(['r1'], CASES[0][1]); await ev(`window.__signedCalls = []; document.querySelector('#server-row-r1 [data-action="open"]').click(); true`);
            await waitFor(`document.querySelector('.servers-page .signed-devices')?.dataset.signedDevices === 'on'`, `${w}px: the remote's page says On`);
            const fact = await ev(`(() => { const dd = document.querySelector('.servers-page .signed-devices').closest('dd'); return { label: dd.previousElementSibling.textContent, calls: window.__signedCalls.length }; })()`);
            assert.deepEqual(fact, { label: 'Trusted device required', calls: 1 }, `${w}px: the page's fact, read fresh: ${JSON.stringify(fact)}`);
            assert.ok(await overflow() <= 1, `${w}px: the remote's page does not scroll sideways`);
            await shot(`local-page-${w}`);
            await answer(['r1'], CASES[4][1]); await ev(`document.getElementById('servers-back').click(); true`); await waitFor(`!!document.querySelector('#server-row-r1 [data-action="open"]')`, 'back');
            await ev(`document.querySelector('#server-row-r1 [data-action="open"]').click(); true`);
            await waitFor(`document.querySelector('.servers-page .signed-devices')?.dataset.signedDevices === 'unavailable'`, `${w}px: a refused read on the page says Unavailable`);
            await ev(`document.getElementById('servers-back').click(); true`);
            checks += 3;
        } catch (e) { failed.push(e); } }

        // ── Coral Hub: two linked computers (Laptop m1, Desktop m2) ──
        await setupHubWorld({ client, Page, Emulation, width: 1280, height: 900, mobile: false });
        await Page.addScriptToEvaluateOnNewDocument({ source: STUB }); // over the Hub world's own fetch stub, which answers every /api/remote/ path itself
        const redrawCloud = () => ev(`(async () => { const m = await import((window.__coralStatic || '/static/') + 'cloud_server_view.js'); m.serverView.render(); return true; })()`);
        for (const [w, mobile] of [[1280, false], [390, true]]) { try {
            await Emulation.setDeviceMetricsOverride({ width: w, height: 900, deviceScaleFactor: 1, mobile }); await Emulation.setTouchEmulationEnabled({ enabled: mobile });
            const loaded = Page.loadEventFired(); await Page.navigate({ url: BASE + '/' }); await loaded;
            await coralReady(ev, 'startup', 'settings');
            for (const [name, a, want] of CASES) {
                await answer(['m1'], a); await answer(['m2'], CASES[0][1]); await forget(['m1', 'm2']);
                await ev(`window.__signedCalls = []; true`);
                if (name === 'true') { await ev(`window.switchNavTab('servers'); true`); await waitFor(`!!document.querySelector('#server-row-m1 .cs-open')`, 'the Hub list'); await shot(`hub-list-${w}`); } else await redrawCloud();
                await waitFor(`['m1', 'm2'].every(id => { const e = document.querySelector('#server-row-' + id + ' .signed-devices'); return e && e.dataset.signedDevices !== 'checking'; })`, `Hub ${w}px ${name}: the cells settle`);
                const got = await cell('.signed-devices', 'm1', 'm2');
                assert.equal(got.m1.text, want, `Hub ${w}px ${name}: a Hub-linked computer says ${want}: ${JSON.stringify(got.m1)}`);
                assert.equal(got.m2.text, 'On', `Hub ${w}px ${name}: the other computer keeps its own answer`);
                assert.deepEqual(await ev(`window.__signedCalls.slice().sort()`), ['m1', 'm2'], `Hub ${w}px ${name}: each computer read once, through the Hub`);
                checks += 3;
                if (name === 'true') {
                    assert.ok(await header(), `Hub ${w}px: the list has the Trusted device required column`);
                    assert.ok(await overflow() <= 1, `Hub ${w}px: nothing scrolls sideways`);
                    checks += 2;
                }
            }
            // Offline: Unavailable, nothing asked.
            await forget(['m1', 'm2']); await ev(`window.__signedCalls = []; window.__computers[0].online = false; window.__computers[0].status = 'offline'; true`);
            await ev(`window.switchNavTab('agents'); true`); await ev(`window.switchNavTab('servers'); true`);
            await waitFor(`document.querySelector('#server-row-m1 .signed-devices')?.dataset.signedDevices === 'unavailable' && !document.querySelector('#server-row-m1 .cs-open')?.getAttribute('aria-label').includes(', online')`, `Hub ${w}px: the offline computer`);
            await forget(['m1']); await ev(`window.__signedCalls = []; true`); await redrawCloud(); // the first draw after the tab opens may be of the list read before; this one is of the offline computer
            assert.equal(await ev(`document.querySelector('#server-row-m1 .signed-devices')?.dataset.signedDevices`), 'unavailable', `Hub ${w}px: an offline computer is Unavailable, never Off`);
            assert.equal(await ev(`window.__signedCalls.includes('m1')`), false, `Hub ${w}px: an offline computer is not asked`);
            await ev(`window.__computers[0].online = true; window.__computers[0].status = 'online'; true`);
            // The computer's page: the fact.
            await answer(['m1'], CASES[1][1]); await ev(`window.__signedCalls = []; true`);
            await waitFor(`!!document.querySelector('#server-row-m1 .cs-open')?.getAttribute('aria-label').includes(', online')`, 'm1 online again', 15000);
            await ev(`document.querySelector('#server-row-m1 .cs-open').click(); true`);
            await waitFor(`document.querySelector('.cs-page .signed-devices')?.dataset.signedDevices === 'off'`, `Hub ${w}px: the computer's page says Off`);
            const label = await ev(`document.querySelector('.cs-page .signed-devices').closest('dd').previousElementSibling.textContent`);
            assert.equal(label, 'Trusted device required', `Hub ${w}px: the page's fact has the column's label`);
            assert.ok(await overflow() <= 1, `Hub ${w}px: the computer's page does not scroll sideways`);
            await shot(`hub-page-${w}`);
            await ev(`document.getElementById('servers-back').click(); true`);
            checks += 4;
        } catch (e) { failed.push(e); } }
        for (const e of failed.slice(1)) console.error(e);
        if (failed.length) throw failed[0];
        console.log(`PASS trusted device required on the Computers list and page: ${checks} checks (this computer, a remote, a Hub-linked one; true, false, missing, not a boolean, refused, error, network failure, offline; 1280 and 390)`);
    } finally { await client.close(); }
})().catch(e => { console.error(e); process.exitCode = 1; });
