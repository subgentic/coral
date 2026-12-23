// The subscription quota card (task #28570, goal #479, the approved mock of task #28563), on its own Analytics tab, Subscriptions (task #28736: not a card in the Inbox sidebar, not above Usage).
// GET /api/quota and POST /api/quota/refresh are answered by the page (no live provider is read):
//  - the Inbox and the Overview draw no card and ask for nothing; the Subscriptions entry of the Analytics list opens it;
//  - normal: each provider's name, source, age, 5-hour and Weekly bars with the percentage written, Antigravity's two groups;
//  - high use: amber from 80 percent, red from 95, the colour never the only signal;
//  - stale: the provider's age says "last read ..."; a window with no used_fraction draws no bar;
//  - none listed, a 403 and a 404: the tab says so in one line (and nothing else is shown);
//  - a team or computer label on a provider is shown as plain text;
//  - Refresh asks POST /api/quota/refresh once per press and draws its answer; a redraw asks nothing;
//  - at 1280 and 390 px nothing overflows sideways and each button is 44 px or more; contrast and the focus ring pass in both themes.
'use strict';
const CDP = require('./helpers/cdp');
const BASE = require('./test_base').BASE;
const { setTheme, auditRegion } = require('./helpers/contrast');

const results = [];
const check = (label, ok, detail) => { results.push(!!ok); console.log(`[${ok ? 'PASS' : 'FAIL'}] ${label}${detail !== undefined ? ' — ' + detail : ''}`); };

const iso = ms => new Date(Date.now() + ms).toISOString();
const win = (window, f, reset, group = null) => ({ window, group, used_fraction: f, resets_at: reset });
const doc = (over = {}) => ({
    v: 1, refreshed_at: iso(0), stale: false, providers: [
        { provider: 'claude', source: 'session', as_of: iso(0), stale: false, windows: [win('5h', 0.7, iso(3600e3)), win('weekly', 0.49, iso(2 * 86400e3))] },
        { provider: 'agy', source: 'agy usage', as_of: iso(0), stale: false, windows: [win('5h', 0.45, iso(3600e3)), win('weekly', 0.09, iso(9 * 86400e3)),
            win('5h', 0.45, iso(3600e3), 'Gemini Models'), win('weekly', 0.09, iso(9 * 86400e3), 'Gemini Models'), win('5h', 0.31, iso(3600e3), 'Claude and GPT models'), win('weekly', 0.06, iso(9 * 86400e3), 'Claude and GPT models')] },
        { provider: 'codex', source: 'ChatGPT plan', as_of: iso(-120e3), stale: false, windows: [win('5h', 0.22, iso(7200e3)), win('weekly', 0.14, iso(3 * 86400e3))] },
    ], ...over,
});

(async () => {
    const client = await CDP({ port: Number(process.env.CDP_PORT || 9222) });
    const { Page, Runtime, Emulation } = client;
    const ev = async expression => {
        const r = await Runtime.evaluate({ expression, returnByValue: true, awaitPromise: true });
        if (r.exceptionDetails) throw new Error(JSON.stringify(r.exceptionDetails).slice(0, 400));
        return r.result.value;
    };
    const { waitFor, coralReady } = require('./helpers/wait').bind(ev);
    const until = (expr, what, ms = 10000) => waitFor(expr, what, { timeout: ms, soft: true });
    const MOD = `(window.__coralStatic||'/static/')`;
    const setQuota = o => ev(`(window.__quotaMock.get = ${JSON.stringify(o.get)}, window.__quotaMock.post = ${JSON.stringify(o.post === undefined ? null : o.post)}, true)`);
    const read = () => ev(`import(${MOD} + 'quota_card.js').then(m => m.readQuota()).then(() => true)`);
    const HOST = '#cost-subscriptions';
    // The Analytics list's Subscriptions entry: on a computer width the list is the sidebar, on a phone it is the screen before the page.
    const openSubs = async () => {
        await ev(`switchNavTab('tokens'); true`);
        await until(`!!document.querySelector('#cost-nav-list [data-view="subscriptions"]') || [...document.querySelectorAll('.sidebar-pane[data-pane="tokens"] li .row-btn')].some(x => x.textContent.trim() === 'Subscriptions')`, 'the Subscriptions entry');
        await ev(`(() => { const b = document.querySelector('#cost-nav-list [data-view="subscriptions"]') || [...document.querySelectorAll('.sidebar-pane[data-pane="tokens"] li .row-btn')].find(x => x.textContent.trim() === 'Subscriptions'); b.click(); return true; })()`);
        await until(`document.getElementById('cost-dashboard-view').dataset.view === 'subscriptions' && document.querySelector('${HOST}') && document.getElementById('cost-subscriptions-section').getClientRects().length > 0`, 'the Subscriptions tab shown');
    };
    try {
        await Page.enable();
        await Page.addScriptToEvaluateOnNewDocument({ source: `(() => {
            const real = window.fetch.bind(window);
            window.__quotaMock = { get: { status: 404, body: null }, post: null, gets: 0, posts: 0 };
            window.fetch = (u, o) => {
                const url = String(u && u.url || u), m = window.__quotaMock, method = ((o && o.method) || 'GET').toUpperCase();
                if (/\\/api\\/quota\\/refresh(\\?|$)/.test(url)) { m.posts++; const r = m.post || m.get; return Promise.resolve(new Response(JSON.stringify(r.body), { status: r.status, headers: { 'Content-Type': 'application/json' } })); }
                if (/\\/api\\/quota(\\?|$)/.test(url) && method === 'GET') { m.gets++; return Promise.resolve(new Response(JSON.stringify(m.get.body), { status: m.get.status, headers: { 'Content-Type': 'application/json' } })); }
                return real(u, o);
            };
        })();` });
        const loaded = Page.loadEventFired();
        await Page.navigate({ url: BASE + '/' });
        await loaded;
        await coralReady();
        await ev(`window.__quotaMock.get = ${JSON.stringify({ status: 200, body: doc() })}; true`);

        // ── The Inbox and the Overview draw no card and ask for nothing ────
        await ev(`switchNavTab('hub-inbox'); true`);
        await new Promise(r => setTimeout(r, 2500)); // sleep-ok: the Inbox's lazy modules load after the tab opens; what they do NOT fetch is what is checked
        const inbox = await ev(`({ card: !!document.getElementById('inbox-quota') || !!document.querySelector('.quota'), gets: window.__quotaMock.gets, files: performance.getEntriesByType('resource').filter(e => /quota/.test(e.name)).length })`);
        check('the Inbox draws no Quota card, reads no quota and loads no quota file', !inbox.card && inbox.gets === 0 && inbox.files === 0, JSON.stringify(inbox));
        await ev(`switchNavTab('tokens'); true`);
        await until(`document.getElementById('cost-dashboard-view').dataset.view === 'overview'`, 'the Analytics Overview');
        await new Promise(r => setTimeout(r, 1500)); // sleep-ok: as above, for the Analytics page
        const over = await ev(`({ card: !!document.getElementById('cost-quota') || !!document.querySelector('.quota'), gets: window.__quotaMock.gets, files: performance.getEntriesByType('resource').filter(e => /quota/.test(e.name)).length, entry: [...document.querySelectorAll('#cost-nav-list [data-view]')].map(b => b.textContent.trim()).includes('Subscriptions') })`);
        check('the Overview (and Usage) have no plan-limits card above the tiles and read no quota', !over.card && over.gets === 0 && over.files === 0, JSON.stringify(over));
        check('the Analytics list has a Subscriptions entry', over.entry);

        // ── Subscriptions tab ──────────────────────────────────────────────
        await openSubs();
        await until(`!!document.querySelector('${HOST} .quota-prov')`, 'the card on the Subscriptions tab');
        const full = await ev(`(() => { const h = document.querySelector('${HOST}'), sec = document.getElementById('cost-subscriptions-section');
            return { hidden: h.hidden, inTab: sec.dataset.cview === 'subscriptions' && sec.contains(h), tiles: !!document.getElementById('cost-summary-cards').closest('[data-cview="subscriptions"]'), provs: [...h.querySelectorAll('.quota-ph b')].map(b => b.textContent),
            groups: [...h.querySelectorAll('.quota-gn')].map(g => g.textContent), title: h.querySelector('.quota-t').textContent, note: h.querySelector('.quota-note').textContent,
            refresh: [...h.querySelectorAll('[data-quota-refresh]')].map(b => b.getAttribute('aria-label')), bars: h.querySelectorAll('[role=progressbar]').length,
            now: [...h.querySelectorAll('.quota-prov')[0].querySelectorAll('[role=progressbar]')].map(p => p.getAttribute('aria-valuenow')), src: h.querySelector('.quota-ph small').textContent }; })()`);
        check('the card is on its own tab, headed Plan limits, with no spend tiles in it', !full.hidden && full.inTab && !full.tiles && full.title === 'Plan limits', JSON.stringify(full));
        check('it lists Claude, Antigravity and Codex', JSON.stringify(full.provs) === '["Claude","Antigravity","Codex"]', JSON.stringify(full.provs));
        check('Antigravity shows its two groups', JSON.stringify(full.groups) === '["Gemini Models","Claude and GPT models"]', JSON.stringify(full.groups));
        check('each provider has its own Refresh', JSON.stringify(full.refresh) === '["Refresh Claude quota","Refresh Antigravity quota","Refresh Codex quota"]', JSON.stringify(full.refresh));
        check('every window is drawn (6 plain + 4 grouped) and carries the used percent', full.bars === 10 && JSON.stringify(full.now) === '["70","49"]', `${full.bars} bars ${JSON.stringify(full.now)}`);
        check('the provider line says source and age; the note points at Overview, not "below"', /session · just now/.test(full.src) && /API-key providers are in Overview/.test(full.note), `${full.src} / ${full.note}`);
        check('the percentage is written beside the bar', await ev(`/70% used/.test(document.querySelector('${HOST}').textContent) && /5-hour limit/.test(document.querySelector('${HOST}').textContent)`));

        // ── High use: amber from 80, red from 95 ───────────────────────────
        const high = doc(); high.providers[0].windows[0].used_fraction = 0.97; high.providers[0].windows[1].used_fraction = 0.83; high.providers[2].windows[0].used_fraction = 0.795;
        await setQuota({ get: { status: 200, body: high } }); await read();
        const lv = await ev(`[...document.querySelectorAll('${HOST} .quota-prov')[0].querySelectorAll('.quota-fill')].map(f => f.className.replace('quota-fill', '').trim()).concat([...document.querySelectorAll('${HOST} .quota-prov')[2].querySelectorAll('.quota-fill')].map(f => f.className.replace('quota-fill', '').trim()))`);
        check('97 percent is red, 83 amber, 79.5 (80 rounded) amber, the rest plain', JSON.stringify(lv) === JSON.stringify(['red', 'amber', 'amber', '']), JSON.stringify(lv));
        check('a high figure is also written', await ev(`/97% used/.test(document.querySelector('${HOST}').textContent) && /83% used/.test(document.querySelector('${HOST}').textContent)`));

        // ── Stale and an unknown window ────────────────────────────────────
        const stale = doc(); stale.providers[0].stale = true; stale.providers[0].as_of = iso(-47 * 60e3); stale.providers[2].windows[0].used_fraction = null;
        await setQuota({ get: { status: 200, body: stale } }); await read();
        const st = await ev(`(() => { const p = document.querySelectorAll('${HOST} .quota-prov'); return { age: p[0].querySelector('small').textContent, cls: p[0].querySelector('small').className,
            bars: p[2].querySelectorAll('[role=progressbar]').length, text: p[2].textContent }; })()`);
        check('a stale provider says when it was last read', /last read 47m ago/.test(st.age) && /quota-stale/.test(st.cls), JSON.stringify(st));
        check('a window with no reading draws no bar and says so', st.bars === 1 && /Waiting for a new reading/.test(st.text) && !/null|NaN/.test(st.text), JSON.stringify(st));

        // ── A team or computer label is plain text ─────────────────────────
        const lab = doc(); lab.providers[0].team = '<b id="qx">Team A</b>'; lab.providers[0].computer = 'mini';
        await setQuota({ get: { status: 200, body: lab } }); await read();
        check('a team and computer label shows as text, never markup', await ev(`(() => { const w = document.querySelector('${HOST} .quota-where'); return !!w && w.textContent === 'mini · <b id="qx">Team A</b>' && !document.getElementById('qx'); })()`));

        // ── Refresh: one POST a press, its answer drawn ────────────────────
        const after = doc(); after.providers[0].windows[0].used_fraction = 0.12;
        await setQuota({ get: { status: 200, body: stale }, post: { status: 200, body: after } }); await read();
        const gets0 = await ev(`window.__quotaMock.gets`);
        await ev(`document.querySelector('${HOST} [data-quota-refresh]').focus(); document.querySelector('${HOST} [data-quota-refresh]').click(); true`);
        await until(`window.__quotaMock.posts === 1 && document.querySelector('${HOST} [role=progressbar]').getAttribute('aria-valuenow') === '12'`, 'the refreshed figures');
        check('one press is one POST /api/quota/refresh and draws its answer', await ev(`window.__quotaMock.posts`) === 1 && await ev(`document.querySelector('${HOST} [role=progressbar]').getAttribute('aria-valuenow')`) === '12');
        check('the pressed Refresh keeps the keyboard focus through the redraw (a new button, still focused, not disabled)', await ev(`(() => { const a = document.activeElement; return !!a && a.matches('${HOST} [data-quota-refresh]') && a.isConnected && !a.disabled; })()`));
        check('the bars are named with their provider', await ev(`[...document.querySelectorAll('${HOST} [role=progressbar]')].map(p => p.getAttribute('aria-label')).slice(0, 4).join('|')`) === 'Claude 5-hour limit|Claude Weekly|Antigravity 5-hour limit|Antigravity Weekly');
        check('no read repeated: a redraw asks nothing', await ev(`window.__quotaMock.posts`) === 1 && (await ev(`window.__quotaMock.gets`)) === gets0);

        // ── Nothing to list: none listed, 403, 404 say so, in one line ──────
        for (const [label, got] of [['no subscription provider', { status: 200, body: doc({ providers: [] }) }], ['403', { status: 403, body: { error: 'operator only' } }], ['404', { status: 404, body: null }]]) {
            await setQuota({ get: got }); await read();
            const hid = await ev(`(() => { const h = document.querySelector('${HOST}'); return { shown: !h.hidden, text: h.textContent.trim(), cards: h.querySelectorAll('.quota').length }; })()`);
            check(`${label}: the tab says no subscription plan is signed in, and draws no card`, hid.shown && /No subscription plans are signed in/.test(hid.text) && hid.cards === 0, JSON.stringify(hid));
        }
        await setQuota({ get: { status: 200, body: doc() } }); await read();

        // ── Contrast and focus ring: both themes, both widths, with amber, red and stale text ──
        const mixed = doc(); mixed.providers[0].windows[0].used_fraction = 0.97; mixed.providers[0].windows[1].used_fraction = 0.83; mixed.providers[2].stale = true; mixed.providers[2].as_of = iso(-47 * 60e3);
        await setQuota({ get: { status: 200, body: mixed } }); await read();
        for (const [w, h, mobile] of [[1280, 900, false], [390, 844, true]]) {
            await Emulation.setDeviceMetricsOverride({ width: w, height: h, deviceScaleFactor: 1, mobile });
            for (const theme of ['dark', 'light']) {
                await setTheme(ev, theme);
                await openSubs(); await until(`!!document.querySelector('${HOST} .quota-prov')`, 'the card');
                const r = await auditRegion(ev, [HOST], { focus: [`${HOST} [data-quota-refresh]`] });
                check(`Subscriptions tab, ${theme}, ${w}px: contrast and focus ring pass`, r.checked > 0 && !r.fails.length, JSON.stringify(r.fails).slice(0, 400));
            }
            await setTheme(ev, 'dark');
        }
        await Emulation.clearDeviceMetricsOverride();
        await setQuota({ get: { status: 200, body: doc() } }); await read();

        // ── Layout: 1280 and 390, no sideways overflow, 44 px buttons ───────
        for (const [w, h, mobile] of [[1280, 900, false], [390, 844, true]]) {
            await Emulation.setDeviceMetricsOverride({ width: w, height: h, deviceScaleFactor: 1, mobile });
            await openSubs();
            await until(`!!document.querySelector('${HOST} .quota-prov')`, `the card at ${w}`);
            const m = await ev(`(() => { const h = document.querySelector('${HOST}'), r = h.getBoundingClientRect(), g = h.querySelector('.quota-grid');
                return { over: h.scrollWidth > h.clientWidth + 1, page: document.documentElement.scrollWidth > innerWidth, right: Math.round(r.right), vw: innerWidth, cols: getComputedStyle(g).gridTemplateColumns.split(' ').length,
                    small: [...h.querySelectorAll('button')].filter(b => b.getBoundingClientRect().height < 43.5).length }; })()`);
            check(`Subscriptions tab at ${w}px: inside the screen, ${w > 760 ? 3 : 1} column(s), buttons 44px`, !m.over && !m.page && m.right <= m.vw && m.cols === (w > 760 ? 3 : 1) && m.small === 0, JSON.stringify(m));
        }
        if (process.env.QUOTA_SHOTS) { // review evidence only (not a check): the tab, written to QUOTA_SHOTS/<name>.png
            const emit = async (name, clipExpr) => {
                const c = await ev(clipExpr); if (!c) { console.log(`SHOT-MISSING ${name}`); return; }
                const d = await Page.captureScreenshot({ format: 'png', clip: { x: c.x, y: c.y, width: c.width, height: c.height, scale: 1 }, captureBeyondViewport: true });
                require('node:fs').writeFileSync(`${process.env.QUOTA_SHOTS}/${name}.png`, Buffer.from(d.data, 'base64'));
            };
            const page = `(() => { const e = document.getElementById('cost-page') || document.getElementById('cost-dashboard-view'); const r = e.getBoundingClientRect(); return { x: Math.max(0, r.left + scrollX), y: Math.max(0, r.top + scrollY), width: Math.min(r.width, innerWidth), height: Math.min(r.height, 900) }; })()`;
            const hi = doc(); hi.providers[0].windows[0].used_fraction = 0.97; hi.providers[0].windows[1].used_fraction = 0.83; hi.providers[1].windows[5].used_fraction = 0.96;
            for (const [w, h, mobile] of [[1280, 900, false], [390, 844, true]]) {
                await Emulation.setDeviceMetricsOverride({ width: w, height: h, deviceScaleFactor: 1, mobile });
                for (const theme of ['dark', 'light']) {
                    await setTheme(ev, theme);
                    for (const st of ['normal', 'high', 'empty']) {
                        await setQuota({ get: { status: 200, body: st === 'high' ? hi : st === 'empty' ? doc({ providers: [] }) : doc() } }); await read();
                        await openSubs();
                        await emit(`app_subscriptions_${w}_${theme}_${st}`, page);
                    }
                }
            }
        }
        await Emulation.clearDeviceMetricsOverride();
    } catch (e) {
        check('the test ran', false, e.stack || String(e));
    } finally {
        await client.close();
    }
    const failed = results.filter(r => !r).length;
    console.log(`\n${results.length - failed}/${results.length} passed`);
    process.exit(failed ? 1 : 0);
})();
