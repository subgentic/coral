// Live from the Hub (v2.2.0, task #28294, the approved mock's section B): Settings > Coral Hub and remote access > Live: the two switches "Allow Live from the Hub" and "Allow public links".
// Both off until turned on here, a PUT per change with exactly that one key, the line "Turned off from the Hub by ..." only while the Hub's turn-off stands, the notice with its dismiss,
// and the whole group gone when this computer's read is refused (a page shown through a Hub). Both themes, desktop and phone; the account text is inert. All transport is fake.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const { setTheme } = require('./helpers/contrast');
const BASE = require('./test_base').BASE;
const { coralReady } = require('./helpers/wait');
(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    try {
        const STUB = `(() => {
            const real = fetch, json = (b, status = 200) => Promise.resolve(new Response(JSON.stringify(b), { status, headers: { 'content-type': 'application/json' } }));
            window.__sw = { allow_live_from_hub: false, allow_public: false }; window.__refuse = false; window.__puts = [];
            window.fetch = (u, o = {}) => { const p = new URL(String(u), location.origin).pathname, method = o.method || 'GET';
                if (p === '/api/live/settings') {
                    if (window.__refuse) return json({ error: 'not_paired_owner' }, 403);
                    if (method === 'PUT') { const b = JSON.parse(o.body); window.__puts.push(b); Object.assign(window.__sw, b); }
                    return json(window.__sw); }
                if (p === '/api/cloud/status') return json({ configured: true, state: 'idle', hub_url: 'https://hub.example', max_mode: 'view', max_mode_saved: false, allow_hub_auto_accept: true, redact_tokens: true, hub_cross_team_settings: true });
                if (p === '/api/cloud/links') return json({ links: [], max_links: 3, adding: [] });
                if (p.includes('/api/system/hub-operator')) return json({ linked: false, disabled: false });
                if (p.includes('/api/auth/setup-code/show')) return json({ error: 'none' }, 409);
                return real(u, o); };
            return true; })()`;
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD + '\n' + STUB });
        const S = `(window.__coralStatic || '/static/')`;
        const shot = async name => {
            if (!process.env.SHOT_B64) return;
            const w = await ev('innerWidth');
            const r = await ev(`(() => { const b = document.getElementById('settings-live').getBoundingClientRect(); return [Math.max(0, b.top - 60), b.height + 70]; })()`);
            const png = (await Page.captureScreenshot({ format: 'jpeg', quality: 55, clip: { x: 0, y: r[0], width: w, height: r[1], scale: w > 600 ? 0.6 : 1 } })).data;
            console.log(`B64START ${name}\n${png}\nB64END`);
        };
        const load = async (w, theme) => {
            await Emulation.setDeviceMetricsOverride({ width: w, height: 900, deviceScaleFactor: 1, mobile: w < 600 });
            await Emulation.setEmulatedMedia({ features: [{ name: 'prefers-color-scheme', value: theme }] });
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev); await setTheme(ev, theme);
            await ev(`(async () => { await window.__coral.buildAllLazy(); const cc = await import(${S} + 'cloud_connect.js'); cc.initCloudConnect(); await cc.loadCloudStatus(); await window.showSettingsModal('network'); return true; })()`);
            await waitFor(`(() => { const g = document.getElementById('settings-live'); return !!g && !g.hidden && g.getClientRects().length > 0; })()`, 'the Live group is shown');
            await ev(`document.getElementById('settings-live').scrollIntoView({ block: 'center' }); true`);
        };
        const text = sel => ev(`(() => { const e = document.querySelector(${JSON.stringify(sel)}); return e ? e.textContent.replace(/\\s+/g, ' ').trim() : null; })()`);
        for (const [w, theme] of [[1280, 'dark'], [1280, 'light'], [390, 'dark'], [390, 'light']]) {
            await load(w, theme);
            const tag = `${w} ${theme}`;
            assert.equal(await text('#settings-live .coral-live-grouphead'), 'Live');
            assert.equal(await text('label[for=settings-live-from-hub]'), 'Allow Live from the Hub');
            assert.equal(await text('label[for=settings-live-public]'), 'Allow public links');
            assert.equal(await text('#settings-live-from-hub-desc'), "Lets the Hub's owner start, change and stop a live link for this computer. Only you can turn this on, here. The Hub can turn it off.");
            assert.equal(await text('#settings-live-public-desc'), 'Lets a live link be seen by anyone with its address. Only you can turn this on, here. The Hub can turn it off.');
            assert.match(await text('#settings-live'), /Turning a switch off stops the links it covers at once\. A switch never starts a link\.$/);
            assert.deepEqual(await ev(`['settings-live-from-hub', 'settings-live-public'].map(i => document.getElementById(i).checked)`), [false, false], 'both off by default (' + tag + ')');
            assert.equal(await ev(`document.getElementById('settings-live-notice').hidden && document.getElementById('settings-live-from-hub-src').hidden`), true, 'never changed: no notice, no source line');
            if (w < 600) assert.equal(await ev(`['settings-live-from-hub', 'settings-live-public'].every(i => document.getElementById(i).closest('.check-hit').getBoundingClientRect().height >= 44)`), true, 'tap targets are 44 px (' + tag + ')');
            assert.equal(await ev(`document.documentElement.scrollWidth <= innerWidth`), true, 'no sideways scroll (' + tag + ')');
            await shot(`live-switches-off-${w}-${theme}`);
        }
        // turning on here: one PUT with only that key; the page shows what the server answered
        await load(1280, 'light');
        await ev(`document.getElementById('settings-live-from-hub').click(); true`);
        await waitFor(`window.__puts.length === 1`, 'a PUT was sent');
        assert.deepEqual(await ev(`window.__puts`), [{ allow_live_from_hub: true }]);
        await ev(`document.getElementById('settings-live-public').click(); true`);
        await waitFor(`window.__puts.length === 2`, 'the second PUT');
        assert.deepEqual(await ev(`window.__puts[1]`), { allow_public: true });
        assert.deepEqual(await ev(`['settings-live-from-hub', 'settings-live-public'].map(i => document.getElementById(i).checked)`), [true, true]);
        await shot('live-switches-on-1280-light');
        // the Hub turned one off: a source line and a notice, with the account as text; the other row is untouched
        const at = Math.floor(Date.now() / 1000) - 120;
        await ev(`window.__sw = { allow_live_from_hub: false, allow_public: true, live_from_hub_via: 'hub', live_from_hub_by: '<img src=x onerror=window.__pwn=1>chris@acme.dev',
            hub_notice: { switch: 'allow_live_from_hub', by: 'chris@acme.dev', at: ${at}, stopped: 1 } }; (async () => { (await import(${S} + 'live_switches.js')).loadLiveSwitches(); })(); true`);
        await waitFor(`!document.getElementById('settings-live-from-hub-src').hidden`, 'the source line is shown');
        assert.match(await text('#settings-live-from-hub-src'), /^cloudTurned off from the Hub by <img src=x onerror=window\.__pwn=1>chris@, 2 minutes ago$/);
        assert.equal(await ev(`document.getElementById('settings-live-public-src').hidden`), true, 'the other switch has no source line');
        assert.equal(await text('#settings-live-notice strong'), 'Allow Live from the Hub was turned off from the Hub');
        assert.equal(await text('#settings-live-notice .coral-live-muted'), 'By chris@acme.dev, 2 minutes ago. 1 live link was stopped.');
        assert.equal(await ev(`!!document.querySelector('#settings-live img') || !!window.__pwn`), false, 'the account is text, never markup (and cut at 40 characters)');
        await shot('live-switches-hub-off-1280-light');
        await ev(`document.querySelector('#settings-live-notice .coral-live-hubx').click(); true`);
        assert.equal(await ev(`document.getElementById('settings-live-notice').hidden`), true, 'dismissed');
        // a change the server refuses puts the switch back and says so
        await ev(`window.__refuse = false; window.__sw = { allow_live_from_hub: false, allow_public: false }; window.fetch = ((f) => (u, o = {}) => (o.method === 'PUT' && String(u).endsWith('/api/live/settings')) ? Promise.resolve(new Response('{}', { status: 403 })) : f(u, o))(window.fetch); document.getElementById('settings-live-from-hub').click(); true`);
        await waitFor(`!document.getElementById('settings-live-msg').hidden`, 'the refusal is said');
        assert.equal(await ev(`document.getElementById('settings-live-from-hub').checked`), false, 'the switch is put back');
        // a refused read (the page is shown through a Hub): the group is gone
        await ev(`window.__refuse = true; (async () => { (await import(${S} + 'live_switches.js')).loadLiveSwitches(); })(); true`);
        await waitFor(`document.getElementById('settings-live').hidden`, 'the group is hidden when the read is refused');
        console.log('PASS live switches: both off by default, a PUT per change, the Hub-off line and notice with dismiss, a refused change, a refused read hides the group, both themes at 1280 and 390');
        if (process.env.SHOT_B64) process.exitCode = 3;
    } finally { await client.close(); }
})().catch(e => { console.error(e); process.exitCode = 1; });
