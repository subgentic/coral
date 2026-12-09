// The usage statistics question (task #25263, the Operator's approved mock): a strip fixed at the foot of the screen (above the phone bar at 390) that moves nothing on the page, with the
// approved words, a link to what is sent and two 44 px buttons; never with the alert offer; the answer is saved on the server as telemetry_consent and the question does not come back.
// 390 (touch) and 1280, isolated dev server. The runner sets CORAL_TELEMETRY_DISABLED (the dashboard then never asks), so the page's read of /api/system/privacy is answered as an install that
// was not asked yet; the answer itself goes to the real server and is read back from it. The suite's answers are taken out again when it ends (settings_guard).
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const { settle, coralReady, waitStable } = require('./helpers/wait').bind(ev);
    const guard = await require('./helpers/settings_guard').guardSettings(); // the answers this suite saves are taken out again (#4849)
    const shot = require('./helpers/scene_shots')(Page, 'usage-offer-clearance');
    const MOD = `(window.__coralStatic || '/static/')`;
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        for (const [w, h, mobile, answer] of [[1280, 800, false, 'yes'], [390, 844, true, 'no']]) {
            await Emulation.setDeviceMetricsOverride({ width: w, height: h, deviceScaleFactor: 1, mobile }); await Emulation.setTouchEmulationEnabled({ enabled: mobile });
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady();
            await ev(`(() => {
                function N() {} Object.defineProperty(N, 'permission', { get: () => 'default' }); N.requestPermission = async () => 'granted'; window.Notification = N; // a browser that could still turn alerts on
                localStorage.clear(); localStorage.setItem('coral-usage-ask-visited', '1'); // not this browser's first visit
                document.getElementById('usage-offer-banner')?.remove(); document.getElementById('alerts-offer-banner')?.remove();
                window.__realFetch = window.__realFetch || window.fetch;
                window.fetch = (url, opts) => String(url).startsWith('/api/system/privacy') && !window.__privacyReal
                    ? window.__realFetch(url, opts).then(r => r.json()).then(p => new Response(JSON.stringify({ ...p, telemetry_consent: '', telemetry_env_disabled: false }), { headers: { 'Content-Type': 'application/json' } }))
                    : window.__realFetch(url, opts);
                return true;
            })()`);
            await ev(`window.switchNavTab('hub-inbox'); true`);
            await settle(600);
            await ev(`document.fonts.ready.then(() => true)`);
            await waitStable(`JSON.stringify(document.querySelector('.layout').getBoundingClientRect().toJSON())`, 'the loaded Inbox geometry', 400);
            const before = await ev(`JSON.stringify([...document.querySelectorAll('main, header.top-bar, .phone-nav')].filter(e => e.getClientRects().length).map(e => { const b = e.getBoundingClientRect(); return [e.tagName, Math.round(b.top), Math.round(b.left), Math.round(b.width)]; }))`);
            assert.equal(await ev(`import(${MOD} + 'usage_offer.js').then(m => m.offerUsageStats())`), true, `${w}: asked`);
            await waitFor(`!!document.getElementById('usage-offer-banner')`, 'the strip', { timeout: 6000 });
            await settle(300);
            const r = await ev(`(() => {
                const b = document.getElementById('usage-offer-banner'), box = b.getBoundingClientRect(), cs = getComputedStyle(b);
                const nav = [...document.querySelectorAll('.phone-nav')].find(e => e.getClientRects().length);
                const text = b.querySelector('.usage-offer-text'), btns = [...b.querySelectorAll('button')];
                return { pos: cs.position, bottom: Math.round(box.bottom), navTop: nav ? Math.round(nav.getBoundingClientRect().top) : null, vh: innerHeight, h: Math.round(box.height), off: box.right > innerWidth + 1 || box.left < -1,
                    btns: btns.map(x => [x.textContent, Math.round(x.getBoundingClientRect().height), Math.round(x.getBoundingClientRect().width)]), link: (b.querySelector('a') || {}).getAttribute?.('href') || '',
                    cut: text.scrollWidth > text.clientWidth + 1, words: text.textContent,
                    hit: btns.every(x => { const q = x.getBoundingClientRect(); return b.contains(document.elementFromPoint(q.left + q.width / 2, q.top + q.height / 2)); }) };
            })()`);
            assert.ok(await ev(`(()=>{const b=document.getElementById('usage-offer-banner').getBoundingClientRect(),l=document.querySelector('.layout').getBoundingClientRect();return l.bottom<=b.top+1;})()`), `${w}: layout ends above the usage strip`);
            const after = await ev(`JSON.stringify([...document.querySelectorAll('main, header.top-bar, .phone-nav')].filter(e => e.getClientRects().length).map(e => { const b = e.getBoundingClientRect(); return [e.tagName, Math.round(b.top), Math.round(b.left), Math.round(b.width)]; }))`);
            assert.equal(after, before, `${w}: the strip keeps the page top and width in place while reserving its height`);
            assert.equal(r.pos, 'fixed', `${w}: fixed, not in the page's flow: ${JSON.stringify(r)}`);
            if (r.navTop !== null) assert.ok(Math.abs(r.bottom - r.navTop) <= 1, `${w}: it sits on the phone bar: ${JSON.stringify(r)}`);
            else assert.ok(Math.abs(r.bottom - r.vh) <= 1, `${w}: it sits at the foot of the screen: ${JSON.stringify(r)}`);
            assert.deepEqual(r.btns.map(x => x[0]), ['Share usage stats', 'No thanks']);
            assert.ok(r.btns.every(x => x[1] >= 43.5), `${w}: 44 px buttons: ${JSON.stringify(r.btns)}`);
            assert.ok(r.hit, `${w}: a tap in a button's middle reaches it`);
            assert.equal(r.link, '/docs/telemetry');
            assert.equal(r.cut, false, `${w}: the sentence is not cut`);
            assert.equal(r.off, false, `${w}: it fits the width`);
            assert.match(r.words, mobile ? /Share anonymous usage statistics to help improve Coral\?/ : /Help improve Coral by sharing anonymous usage statistics\?/);
            if (!mobile) assert.ok(r.h <= 46, `${w}: one row: ${r.h}`);
            // one strip at a time: the alert offer waits
            assert.equal(await ev(`import(${MOD} + 'alerts_offer.js').then(m => m.offerAlertsAfterLaunch())`), false, `${w}: no alert offer while the question is up`);
            await settle(1500);
            assert.equal(await ev(`document.querySelectorAll('#alerts-offer-banner, #usage-offer-banner').length`), 1, `${w}: one strip`);
            if (process.env.CORAL_SCREENSHOT_DIR) { require('node:fs').mkdirSync(process.env.CORAL_SCREENSHOT_DIR, { recursive: true }); require('node:fs').writeFileSync(`${process.env.CORAL_SCREENSHOT_DIR}/usage-offer-${w}.png`, Buffer.from((await Page.captureScreenshot({ format: 'png' })).data, 'base64')); }
            for (const tab of ['agents','automations','docs','skills']) {
                await ev(`window.switchNavTab('${tab}');true`);
                await settle(500);
                const covered = await ev(`(()=>{const offer=document.getElementById('usage-offer-banner'),box=offer.getBoundingClientRect();return [...document.querySelectorAll('button,input,select,textarea,a[href],[role=button]')].filter(e=>e.getClientRects().length&&!offer.contains(e)).filter(e=>{const r=e.getBoundingClientRect();let top=r.top,bottom=r.bottom,left=r.left,right=r.right;for(let p=e.parentElement;p&&p!==document.body;p=p.parentElement){const c=getComputedStyle(p),b=p.getBoundingClientRect();if(/auto|scroll|hidden|clip/.test(c.overflowY)){top=Math.max(top,b.top);bottom=Math.min(bottom,b.bottom);}if(/auto|scroll|hidden|clip/.test(c.overflowX)){left=Math.max(left,b.left);right=Math.min(right,b.right);}}return right>left&&bottom>top&&left<box.right&&box.left<right&&top<box.bottom&&box.top<bottom;}).map(e=>e.id||e.className||e.tagName);})()`);
                assert.deepEqual(covered, [], `${w} ${tab}: usage strip covers no controls`);
                await shot(w+'-'+tab+'-shown');
            }
            await ev(`window.switchNavTab('hub-inbox');true`);
            await settle(500);
            // the answer is saved on the server, and the question does not come back
            await ev(`document.querySelector('#usage-offer-banner .usage-offer-${answer}').click(); true`);
            await waitFor(`!document.getElementById('usage-offer-banner')`, 'the strip gone after the answer', { timeout: 6000 });
            const saved = await ev(`window.__realFetch('/api/system/privacy', { cache: 'no-store' }).then(r => r.json()).then(p => p.telemetry_consent)`);
            assert.equal(saved, answer, `${w}: the server saved ${answer}`);
            await ev(`window.__privacyReal = true; true`);
            assert.equal(await ev(`(async () => { const p = await window.__realFetch('/api/system/privacy').then(r => r.json()); const m = await import(${MOD} + 'usage_offer.js'); return m.usageQuestionDue({ ...p, telemetry_env_disabled: false }); })()`), false, `${w}: answered, so not asked again`);
            console.log(`ok ${w}`);
        }
        console.log('PASS the usage statistics question: a fixed strip that moves nothing, one at a time, the answer saved once');
    } finally { await guard.restore(); await client.close(); }
})().catch(e => { console.error(e && e.message || e); process.exit(1); });
