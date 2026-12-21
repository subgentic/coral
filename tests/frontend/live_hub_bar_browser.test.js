// Live from the Hub (v2.2.0, plan item 4, the approved mock of task #28287): the strip under the top bar while a Hub-started link is live (one link: Stop; two: Stop all), the Needs-you card's
// "Started from the Hub" pill and account line, and the notice for a switch the Hub turned off (dismissable). All transport is fake. Both themes, desktop and phone; the account text is inert.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const { installAudit, setTheme, auditRegion } = require('./helpers/contrast');
const BASE = require('./test_base').BASE;
const { coralReady, nextFrame } = require('./helpers/wait');
(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    try {
        const STUB = `(() => {
            const real = fetch, reply = (x, status = 200) => Promise.resolve(new Response(JSON.stringify(x), { status, headers: { 'content-type': 'application/json' } }));
            const soon = new Date(Date.now() + 36 * 3600000).toISOString(), since = new Date(Date.now() - 3600000).toISOString();
            const mk = (id, team, by) => ({ id, team, hub: '00000000-0000-4000-8000-000000000001', state: 'live', paused_reason: '', created_by: by, started_by: by, live_since: since, expires_at: soon, viewers: { read: true, count: 3 },
                draft: { agent_key: 'be', chat_key: 'be' }, agents: [{ key: 'be', role: 'Backend Dev', status: 'working', chat: true, in_view: true }] });
            window.__links = [mk('one', 'Atlas', '<img src=x onerror=window.__pwn=1>chris@acme.dev')];
            window.__notice = null; window.__calls = [];
            window.fetch = (u, o = {}) => { const p = new URL(String(u), location.origin).pathname, method = o.method || 'GET';
                if (!p.startsWith('/api/live/')) return real(u, o);
                window.__calls.push(method + ' ' + p);
                if (p === '/api/live/links' && method === 'GET') return reply({ links: window.__links, team_open: false });
                if (p === '/api/live/settings') return reply({ allow_live_from_hub: false, allow_public: false, hub_notice: window.__notice });
                if (p.endsWith('/stop')) { const id = p.split('/')[4]; window.__links = window.__links.filter(l => l.id !== id); return reply({ state: 'stopped' }); }
                return reply({ error: 'unexpected' }, 404); };
            window.__mk = mk; return true; })()`;
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD + '\n' + STUB });
        const S = `(window.__coralStatic || '/static/')`;
        // The review pictures: only with SHOT_B64 (a remote run keeps about 100 KB of output): the top of the page, small jpegs, named as the mock's sections.
        const shot = () => async name => {
            if (!process.env.SHOT_B64 || (process.env.SHOT_ONLY && !process.env.SHOT_ONLY.split(',').some(p => name.includes(p)))) return;
            const w = await ev('innerWidth'), h = Math.ceil(await ev(`Math.max(...[...document.querySelectorAll('#live-hub-bar > *, #live-needs-proof')].map(n => n.getBoundingClientRect().bottom), 60) + 24`));
            const png = (await Page.captureScreenshot({ format: 'jpeg', quality: 55, clip: { x: 0, y: 0, width: w, height: h, scale: w > 600 ? 0.6 : 1 } })).data;
            console.log(`B64START ${name}\n${png}\nB64END`);
        };
        const bar = sel => `document.querySelector('#live-hub-bar ${sel}')`;
        const load = async (w, theme) => {
            await Emulation.setDeviceMetricsOverride({ width: w, height: 800, deviceScaleFactor: 1, mobile: w < 600 });
            await Emulation.setEmulatedMedia({ features: [{ name: 'prefers-color-scheme', value: theme }] });
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev); await installAudit(ev); await setTheme(ev, theme);
            await ev(`(async () => { const { state } = await import(${S} + 'state.js'); state.hub = false; window.__needs = await import(${S} + 'live_needs.js'); window.__needs.mountLiveHubBar(); await window.__needs.refreshLiveAttention(); return true; })()`);
        };
        for (const [w, theme] of [[1280, 'dark'], [1280, 'light'], [390, 'dark'], [390, 'light']]) {
            await load(w, theme);
            const tag = `${w} ${theme}`;
            await waitFor(`!!${bar('.coral-live-hubban')}`, 'the banner is shown ' + tag);
            const text = await ev(`${bar('.coral-live-hubtxt strong')}.textContent`);
            assert.match(text, /^Live started from the Hub by .*chris@acme\.dev, until .+, 3 viewers$/, 'one link: who, until when, viewers (' + tag + ')');
            assert.equal(await ev(`${bar('.coral-live-hubtxt span')}.textContent`), 'Atlas · Chat: Backend Dev');
            assert.equal(await ev(`!!${bar('img') } || !!window.__pwn`), false, 'the account is text, never markup (' + tag + ')');
            assert.deepEqual(await ev(`Array.from(document.querySelectorAll('#live-hub-bar .coral-live-hubact button'), b => b.textContent)`), ['Stop', 'Review']);
            assert.equal(await ev(`Array.from(document.querySelectorAll('#live-hub-bar .coral-live-hubact button'), b => b.getBoundingClientRect().height).every(h => h >= 44)`), true, 'tap targets are 44 px (' + tag + ')');
            assert.equal(await ev(`document.documentElement.scrollWidth <= innerWidth`), true, 'no sideways scroll (' + tag + ')');
            assert.equal(await ev(`document.querySelector('#live-hub-bar .coral-live-hubban').getBoundingClientRect().right <= innerWidth`), true);
            await shot()(`live-hub-bar-one-${w}-${theme}`);
        }
        // two links: one banner, one Stop all, and it ends both
        await load(390, 'dark');
        await ev(`window.__links = [window.__mk('one', 'Atlas', 'chris@acme.dev'), window.__mk('two', 'Docs', 'chris@acme.dev')]; window.__needs.refreshLiveAttention(); true`);
        await waitFor(`${bar('.coral-live-hubtxt strong')} && ${bar('.coral-live-hubtxt strong')}.textContent.startsWith('2 live links started from the Hub')`, 'two links, one banner');
        assert.match(await ev(`${bar('.coral-live-hubtxt strong')}.textContent`), /^2 live links started from the Hub, 6 viewers$/);
        assert.match(await ev(`${bar('.coral-live-hubtxt span')}.textContent`), /^Atlas until .+ · Docs until .+ · by chris@acme\.dev$/);
        assert.equal(await ev(`document.querySelectorAll('#live-hub-bar .coral-live-hubban').length`), 1);
        await shot()('live-hub-bar-two-390-dark');
        await ev(`${bar('.coral-live-hubact button')}.click(); true`);
        await waitFor(`!${bar('.coral-live-hubban')}`, 'Stop all ends both and the banner goes');
        assert.deepEqual(await ev(`window.__calls.filter(c => c.endsWith('/stop')).sort()`), ['POST /api/live/links/one/stop', 'POST /api/live/links/two/stop']);
        // a link started here has no banner
        await ev(`window.__links = [{ ...window.__mk('here', 'Atlas', 'you'), started_by: undefined }]; window.__needs.refreshLiveAttention(); true`);
        await nextFrame(ev); await nextFrame(ev); // the absence of a banner: let the repaint run
        assert.equal(await ev(`!!${bar('.coral-live-hubban')}`), false, 'links started here keep today\'s card, no banner');
        // the Needs-you card says where the link came from, and the notice for a switch the Hub turned off: both themes, desktop and phone
        const at = Math.floor(Date.now() / 1000) - 120;
        const audit = async (roots, focus, what) => { const r = await auditRegion(ev, roots, { focus }); assert.equal(r.checked > 0, true, 'the audit looked at something: ' + what); assert.deepEqual(r.fails, [], 'contrast and focus ring: ' + what); };
        for (const [w, theme] of [[1280, 'dark'], [1280, 'light'], [390, 'dark'], [390, 'light']]) {
            await load(w, theme);
            const tag = `${w} ${theme}`;
            await audit(['#live-hub-bar'], ['#live-hub-bar .coral-live-hubact button'], 'the banner and its buttons (' + tag + ')');
            await ev(`window.__links = [window.__mk('one', 'Atlas', 'chris@acme.dev')]; window.__needs.refreshLiveAttention(); true`);
            await waitFor(`!!${bar('.coral-live-hubban')}`, 'banner back');
            await ev(`(() => { document.getElementById('live-needs-proof')?.remove(); const h = document.createElement('div'); h.id = 'live-needs-proof'; document.body.append(h); window.__needs.mountLiveAttention(h); return true; })()`);
            await waitFor(`!!document.querySelector('#live-needs-proof .coral-live-needs')`, 'the card');
            assert.equal(await ev(`document.querySelector('#live-needs-proof .coral-live-needs h2').textContent`), 'Coral Live is on Started from the Hub');
            assert.match(await ev(`document.querySelectorAll('#live-needs-proof .coral-live-needs p')[0].textContent`), /^Atlas · Started from the Hub by chris@acme\.dev · Live since /);
            assert.match(await ev(`document.querySelectorAll('#live-needs-proof .coral-live-needs p')[1].textContent`), /^Until .+ · 3 viewers · Chat: Backend Dev\.$/);
            await audit(['#live-needs-proof'], [], 'the Needs-you card (' + tag + ')');
            await shot()(`live-hub-card-${w}-${theme}`);
            await ev(`document.getElementById('live-needs-proof').remove(); window.__notice = { switch: 'allow_public', by: 'chris@acme.dev', at: ${at}, stopped: 2 }; window.__links = []; document.getElementById('live-hub-bar')?.remove(); window.__needs.mountLiveHubBar(); true`);
            await waitFor(`!!${bar('.coral-live-hubnotice')}`, 'the notice is shown ' + tag);
            assert.equal(await ev(`${bar('.coral-live-hubnotice strong')}.textContent`), 'Allow public links was turned off from the Hub');
            assert.match(await ev(`${bar('.coral-live-hubnotice .coral-live-muted')}.textContent`), /^By chris@acme\.dev, 2 minutes ago\. 2 live links were stopped\. Turn it back on here when you want it\.$/);
            assert.equal(await ev(`${bar('.coral-live-hubx')}.getBoundingClientRect().width >= 44`), true);
            await audit(['#live-hub-bar'], ['#live-hub-bar .coral-live-hubx'], 'the notice (' + tag + ')');
            await shot()(`live-hub-notice-${w}-${theme}`);
            await ev(`${bar('.coral-live-hubx')}.click(); true`);
            assert.equal(await ev(`!!${bar('.coral-live-hubnotice')}`), false, 'dismissed');
            await ev(`Object.keys(localStorage).filter(k => k.includes('hub-notice-dismissed')).forEach(k => localStorage.removeItem(k)); true`); // the next pass starts undismissed
        }
        console.log('PASS live from the Hub: banner (one, two, none for a link started here), Needs-you card pill and account, switch notice and its dismiss, both themes, desktop and phone');
        if (process.env.SHOT_B64) process.exitCode = 3; // the review shots: a failing exit keeps the run's output, which carries the pictures
    } finally { await client.close(); }
})().catch(e => { console.error(e); process.exitCode = 1; });
