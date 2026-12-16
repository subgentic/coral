// Task #26901: the update toast is shown for a release that is not approved only on the Agentic channel. A user on the Approved channel gets nothing for it,
// even from an older server (which sends approved:false with available:true) or a stale answer; the Agentic channel keeps "Not yet approved.". Drives Chrome over
// CDP through agent_view_harness.js against the isolated dev server, with a stub of GET /api/system/update-check.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;

(async () => {
    const { client, Page, Emulation, ev, PRELOAD, install } = await connect();
        const settle = (ms, quietMs = 120) => require('./helpers/wait').settle(ev, ms, quietMs);
    const STUB = `(() => { const real = window.fetch;
        const json = (o, status) => Promise.resolve(new Response(JSON.stringify(o), { status: status || 200, headers: { 'Content-Type': 'application/json' } }));
        window.fetch = (u, o) => { const url = String(u);
            if (url.includes('/api/system/update-check')) return json(window.__uc);
            if (url.endsWith('/api/system/update')) return json({ error: 'none' }, 404);
            return real(u, o); }; return true; })()`;
    // what the page shows after one check with this server answer
    const checkWith = async (answer, force = false) => {
        await ev(`localStorage.removeItem('coral-update-dismissed'); document.getElementById('update-toast')?.remove(); window.__uc = ${JSON.stringify(answer)}; true`);
        await ev(`Promise.resolve(window.checkForUpdates(${force})).then(() => true)`);
        await settle(300);
        return ev(`(() => { const t = document.getElementById('update-toast'); return { shown: !!t, text: t ? t.innerText : '', all: document.body.innerText.includes("You're on the latest version.") }; })()`);
    };
    const offer = { available: true, current: '1.4.141', latest: '1.4.150', release_url: 'https://github.com/subgentic/coral/releases', release_notes: '' };
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        await Emulation.setDeviceMetricsOverride({ width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
        await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired();
        await ev(`localStorage.clear(); true`);
        await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install();
        await require('./helpers/wait').coralReady(ev);
        await ev(STUB);

        let r = await checkWith({ ...offer, channel: 'approved', approved: false });
        assert.equal(r.shown, false, 'Approved channel, release not approved: no toast');

        r = await checkWith({ ...offer, channel: 'approved', approved: false }, true);
        assert.equal(r.shown, false, 'a manual check on the Approved channel shows no toast for it either');
        assert.equal(r.all, true, 'and says the build is on the latest version');

        r = await checkWith({ ...offer, channel: 'approved', approved: true });
        assert.equal(r.shown, true, 'Approved channel, approved release: the toast shows');
        assert.match(r.text, /Coral v1\.4\.150 available/);
        assert.doesNotMatch(r.text, /Not yet approved/);

        r = await checkWith({ ...offer, channel: 'approved' });
        assert.equal(r.shown, true, 'an answer with no approved field (an older server) still shows its toast');

        r = await checkWith({ ...offer, channel: 'agentic', approved: false });
        assert.equal(r.shown, true, 'Agentic channel, release not approved: the toast shows');
        assert.match(r.text, /Agentic channel/);
        assert.match(r.text, /Not yet approved\./);

        r = await checkWith({ available: false, current: '1.4.141', channel: 'approved' });
        assert.equal(r.shown, false, 'nothing available: no toast');
        console.log('PASS update toast: a release that is not approved shows only on the Agentic channel (#26901)');
    } finally { try { await client.close(); } catch (e) { /* closing */ } }
})().catch(e => { console.error(e); process.exit(1); });
