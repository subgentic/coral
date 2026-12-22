// The subscription quota card (task #28570, goal #479, the approved mock of task #28563). GET /api/quota and POST /api/quota/refresh are answered by the page (no live provider is read):
//  - normal: the Inbox sidebar's compact card (bottom of the folders) and the Usage page's expanded card (top, above the tiles), each provider's name, source, age, 5-hour and Weekly bars with
//    the percentage written, Antigravity's two groups on the Usage page only;
//  - high use: amber from 80 percent, red from 95, the colour never the only signal;
//  - stale: the provider's age says "last read ..."; a window with no used_fraction draws no bar;
//  - none listed, a 403 and a 404: the card is hidden and nothing is shown;
//  - a team or computer label on a provider is shown as plain text;
//  - Refresh asks POST /api/quota/refresh once per press and draws its answer; a redraw asks nothing;
//  - at 1280 and 390 px nothing overflows sideways and each button is 44 px or more.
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

        // ── Inbox sidebar, compact ─────────────────────────────────────────
        await ev(`switchNavTab('hub-inbox'); true`);
        await until(`!!document.querySelector('#inbox-quota .quota-prov')`, 'the compact card');
        const compact = await ev(`(() => { const h = document.getElementById('inbox-quota'); return { hidden: h.hidden, provs: [...h.querySelectorAll('.quota-ph b')].map(b => b.textContent),
            bars: h.querySelectorAll('[role=progressbar]').length, groups: h.querySelectorAll('.quota-grp').length, title: h.querySelector('.quota-t').textContent,
            btn: h.querySelector('[data-quota-refresh]').getAttribute('aria-label'), src: h.querySelector('.quota-ph small').textContent,
            now: [...h.querySelectorAll('[role=progressbar]')].map(p => p.getAttribute('aria-valuenow')) }; })()`);
        check('the compact card lists Claude, Antigravity and Codex', JSON.stringify(compact.provs) === '["Claude","Antigravity","Codex"]' && !compact.hidden, JSON.stringify(compact));
        check('the compact card has two bars a provider and no groups', compact.bars === 6 && compact.groups === 0, `${compact.bars} bars, ${compact.groups} groups`);
        check('the bars carry the used percent', JSON.stringify(compact.now) === '["70","49","45","9","22","14"]', JSON.stringify(compact.now));
        check('the provider line says source and age', /session · just now/.test(compact.src), compact.src);
        check('Refresh is one button for the section, named', compact.btn === 'Refresh quota');
        check('the percentage is written beside the bar', await ev(`/70% used/.test(document.getElementById('inbox-quota').textContent) && /5-hour limit/.test(document.getElementById('inbox-quota').textContent)`));

        // ── Usage page, expanded ───────────────────────────────────────────
        await ev(`switchNavTab('tokens'); true`);
        await until(`!!document.querySelector('#cost-quota .quota-prov')`, 'the expanded card');
        const full = await ev(`(() => { const h = document.getElementById('cost-quota'), tiles = document.getElementById('cost-summary-cards');
            return { hidden: h.hidden, above: !!(h.compareDocumentPosition(tiles) & Node.DOCUMENT_POSITION_FOLLOWING), groups: [...h.querySelectorAll('.quota-gn')].map(g => g.textContent), title: h.querySelector('.quota-t').textContent,
            refresh: [...h.querySelectorAll('[data-quota-refresh]')].map(b => b.getAttribute('aria-label')), bars: h.querySelectorAll('[role=progressbar]').length }; })()`);
        check('the Usage card sits above the tiles, headed Plan limits', !full.hidden && full.above && full.title === 'Plan limits', JSON.stringify(full));
        check('Antigravity shows its two groups', JSON.stringify(full.groups) === '["Gemini Models","Claude and GPT models"]', JSON.stringify(full.groups));
        check('each provider has its own Refresh', JSON.stringify(full.refresh) === '["Refresh Claude quota","Refresh Antigravity quota","Refresh Codex quota"]', JSON.stringify(full.refresh));
        check('the expanded card draws every window (6 plain + 4 grouped)', full.bars === 10, String(full.bars));

        // ── High use: amber from 80, red from 95 ───────────────────────────
        const high = doc(); high.providers[0].windows[0].used_fraction = 0.97; high.providers[0].windows[1].used_fraction = 0.83; high.providers[2].windows[0].used_fraction = 0.795;
        await setQuota({ get: { status: 200, body: high } }); await read();
        const lv = await ev(`[...document.querySelectorAll('#cost-quota .quota-prov')[0].querySelectorAll('.quota-fill')].map(f => f.className.replace('quota-fill', '').trim()).concat([...document.querySelectorAll('#cost-quota .quota-prov')[2].querySelectorAll('.quota-fill')].map(f => f.className.replace('quota-fill', '').trim()))`);
        check('97 percent is red, 83 amber, 79.5 (80 rounded) amber, the rest plain', JSON.stringify(lv) === JSON.stringify(['red', 'amber', 'amber', '']), JSON.stringify(lv));
        check('a high figure is also written', await ev(`/97% used/.test(document.getElementById('cost-quota').textContent) && /83% used/.test(document.getElementById('inbox-quota').textContent)`));

        // ── Stale and an unknown window ────────────────────────────────────
        const stale = doc(); stale.providers[0].stale = true; stale.providers[0].as_of = iso(-47 * 60e3); stale.providers[2].windows[0].used_fraction = null;
        await setQuota({ get: { status: 200, body: stale } }); await read();
        const st = await ev(`(() => { const p = document.querySelectorAll('#inbox-quota .quota-prov'); return { age: p[0].querySelector('small').textContent, cls: p[0].querySelector('small').className,
            bars: p[2].querySelectorAll('[role=progressbar]').length, text: p[2].textContent }; })()`);
        check('a stale provider says when it was last read', /last read 47m ago/.test(st.age) && /quota-stale/.test(st.cls), JSON.stringify(st));
        check('a window with no reading draws no bar and says so', st.bars === 1 && /Waiting for a new reading/.test(st.text) && !/null|NaN/.test(st.text), JSON.stringify(st));

        // ── A team or computer label is plain text ─────────────────────────
        const lab = doc(); lab.providers[0].team = '<b id="qx">Team A</b>'; lab.providers[0].computer = 'mini';
        await setQuota({ get: { status: 200, body: lab } }); await read();
        check('a team and computer label shows as text, never markup', await ev(`(() => { const w = document.querySelector('#inbox-quota .quota-where'); return !!w && w.textContent === 'mini · <b id="qx">Team A</b>' && !document.getElementById('qx'); })()`));

        // ── Refresh: one POST a press, its answer drawn ────────────────────
        const after = doc(); after.providers[0].windows[0].used_fraction = 0.12;
        await setQuota({ get: { status: 200, body: stale }, post: { status: 200, body: after } });
        await ev(`switchNavTab('hub-inbox'); true`); await until(`document.getElementById('inbox-quota').getClientRects().length > 0`, 'the Inbox card shown');
        const gets0 = await ev(`window.__quotaMock.gets`);
        await ev(`document.querySelector('#inbox-quota [data-quota-refresh]').focus(); document.querySelector('#inbox-quota [data-quota-refresh]').click(); true`);
        await until(`window.__quotaMock.posts === 1 && document.querySelector('#inbox-quota [role=progressbar]').getAttribute('aria-valuenow') === '12'`, 'the refreshed figures');
        check('one press is one POST /api/quota/refresh and draws its answer', await ev(`window.__quotaMock.posts`) === 1 && await ev(`document.querySelector('#inbox-quota [role=progressbar]').getAttribute('aria-valuenow')`) === '12');
        check('the pressed Refresh keeps the keyboard focus through the redraw (a new button, still focused, not disabled)', await ev(`(() => { const a = document.activeElement; return !!a && a.matches('#inbox-quota [data-quota-refresh]') && a.isConnected && !a.disabled; })()`));
        check('the bars are named with their provider', await ev(`[...document.querySelectorAll('#inbox-quota [role=progressbar]')].map(p => p.getAttribute('aria-label')).slice(0, 4).join('|')`) === 'Claude 5-hour limit|Claude Weekly|Antigravity 5-hour limit|Antigravity Weekly');
        check('a press of the Usage card refreshes it too (and only once)', await ev(`(document.querySelector('#cost-quota [data-quota-refresh]').click(), true)`) && await until(`window.__quotaMock.posts === 2`, 'the second POST'));
        check('no read repeated: a redraw asks nothing', await ev(`window.__quotaMock.posts`) === 2 && (await ev(`window.__quotaMock.gets`)) === gets0);

        // ── Hidden: none listed, 403, 404 ──────────────────────────────────
        for (const [label, got] of [['no subscription provider', { status: 200, body: doc({ providers: [] }) }], ['403', { status: 403, body: { error: 'operator only' } }], ['404', { status: 404, body: null }]]) {
            await setQuota({ get: got }); await read();
            const hid = await ev(`({ i: document.getElementById('inbox-quota').hidden && !document.getElementById('inbox-quota').textContent, c: document.getElementById('cost-quota').hidden && !document.getElementById('cost-quota').textContent })`);
            check(`${label}: both cards are hidden and empty`, hid.i && hid.c, JSON.stringify(hid));
        }
        await setQuota({ get: { status: 200, body: doc() } }); await read();

        // ── Contrast and focus ring: both cards, both themes, both widths, with amber, red and stale text ──
        const mixed = doc(); mixed.providers[0].windows[0].used_fraction = 0.97; mixed.providers[0].windows[1].used_fraction = 0.83; mixed.providers[2].stale = true; mixed.providers[2].as_of = iso(-47 * 60e3);
        await setQuota({ get: { status: 200, body: mixed } }); await read();
        for (const [w, h, mobile] of [[1280, 900, false], [390, 844, true]]) {
            await Emulation.setDeviceMetricsOverride({ width: w, height: h, deviceScaleFactor: 1, mobile });
            for (const theme of ['dark', 'light']) {
                await setTheme(ev, theme);
                await ev(`switchNavTab('tokens'); true`); await until(`document.getElementById('cost-quota').getClientRects().length > 0`, 'the Usage card shown');
                let r = await auditRegion(ev, ['#cost-quota'], { focus: ['#cost-quota [data-quota-refresh]'] });
                check(`Usage card, ${theme}, ${w}px: contrast and focus ring pass`, r.checked > 0 && !r.fails.length, JSON.stringify(r.fails).slice(0, 400));
                await ev(`switchNavTab('hub-inbox'); true`); await until(`!!document.querySelector('#inbox-quota .quota-prov')`, 'the compact card');
                if (w < 500) await ev(`(() => { for (let n = document.getElementById('inbox-quota'); n && n !== document.body; n = n.parentElement) { if (n.hidden) n.hidden = false; if (getComputedStyle(n).display === 'none') n.style.display = 'block'; } return true; })()`);
                r = await auditRegion(ev, ['#inbox-quota'], { focus: ['#inbox-quota [data-quota-refresh]'] });
                check(`Inbox card, ${theme}, ${w}px: contrast and focus ring pass`, r.checked > 0 && !r.fails.length, JSON.stringify(r.fails).slice(0, 400));
            }
            await setTheme(ev, 'dark');
        }
        await Emulation.clearDeviceMetricsOverride();
        await setQuota({ get: { status: 200, body: doc() } }); await read();

        // ── Layout: 1280 and 390, no sideways overflow, 44 px buttons ───────
        for (const [w, h, mobile] of [[1280, 900, false], [390, 844, true]]) {
            await Emulation.setDeviceMetricsOverride({ width: w, height: h, deviceScaleFactor: 1, mobile });
            await ev(`switchNavTab('tokens'); true`);
            await until(`!!document.querySelector('#cost-quota .quota-prov')`, `the Usage card at ${w}`);
            const m = await ev(`(() => { const h = document.getElementById('cost-quota'), r = h.getBoundingClientRect(), g = h.querySelector('.quota-grid');
                return { over: h.scrollWidth > h.clientWidth + 1, right: Math.round(r.right), vw: innerWidth, cols: getComputedStyle(g).gridTemplateColumns.split(' ').length,
                    small: [...h.querySelectorAll('button')].filter(b => b.getBoundingClientRect().height < 43.5).length }; })()`);
            check(`Usage card at ${w}px: inside the screen, ${w > 760 ? 3 : 1} column(s), buttons 44px`, !m.over && m.right <= m.vw && m.cols === (w > 760 ? 3 : 1) && m.small === 0, JSON.stringify(m));
            await ev(`switchNavTab('hub-inbox'); true`);
            await until(`!!document.querySelector('#inbox-quota .quota-prov')`, `the compact card at ${w}`);
            if (w < 500) await ev(`(() => { for (let n = document.getElementById('inbox-quota'); n && n !== document.body; n = n.parentElement) { if (n.hidden) n.hidden = false; if (getComputedStyle(n).display === 'none') n.style.display = 'block'; } return true; })()`); // a phone shows the Inbox's list as the screen before a folder: laid out here so its width is measured
            const c = await ev(`(() => { const h = document.getElementById('inbox-quota'), r = h.getBoundingClientRect(); return { over: h.scrollWidth > h.clientWidth + 1, right: Math.round(r.right), vw: innerWidth,
                small: [...h.querySelectorAll('button')].filter(b => b.getBoundingClientRect().height < 43.5).length }; })()`);
            check(`Inbox card at ${w}px: inside the screen, buttons 44px`, !c.over && c.right <= c.vw && c.small === 0, JSON.stringify(c));
        }
        if (process.env.QUOTA_SHOTS) { // review evidence only (not a check): each card clipped in the app and in the approved mock, written to QUOTA_SHOTS/<name>.png
            const emit = async (name, clipExpr) => {
                const c = await ev(clipExpr); if (!c) { console.log(`SHOT-MISSING ${name}`); return; }
                const d = await Page.captureScreenshot({ format: 'png', clip: { x: c.x, y: c.y, width: c.width, height: c.height, scale: 1 }, captureBeyondViewport: true });
                require('node:fs').writeFileSync(`${process.env.QUOTA_SHOTS}/${name}.png`, Buffer.from(d.data, 'base64'));
            };
            const box = sel => `(() => { const e = document.querySelector(${JSON.stringify(sel)}); if (!e) return null; const r = e.getBoundingClientRect(); return { x: Math.max(0, r.left + scrollX - 8), y: Math.max(0, r.top + scrollY - 8), width: r.width + 16, height: r.height + 16 }; })()`;
            const hi = doc(); hi.providers[0].windows[0].used_fraction = 0.97; hi.providers[0].windows[1].used_fraction = 0.83; hi.providers[1].windows[0].used_fraction = 0.83; hi.providers[1].windows[3].used_fraction = 0.83; hi.providers[1].windows[5].used_fraction = 0.96;
            for (const [w, h, mobile] of [[1280, 900, false], [390, 844, true]]) {
                await Emulation.setDeviceMetricsOverride({ width: w, height: h, deviceScaleFactor: 1, mobile });
                for (const theme of ['dark', 'light']) {
                    await setTheme(ev, theme);
                    for (const st of ['normal', 'high']) {
                        await setQuota({ get: { status: 200, body: st === 'high' ? hi : doc() } }); await read();
                        await ev(`switchNavTab('tokens'); true`); await until(`document.getElementById('cost-quota').getClientRects().length > 0`, 'the Usage card shown');
                        await emit(`app_usage_${w}_${theme}_${st}`, box('#cost-quota'));
                        await ev(`switchNavTab('hub-inbox'); true`); await until(`!!document.querySelector('#inbox-quota .quota-prov')`, 'the compact card');
                        if (w < 500) await ev(`(() => { for (let n = document.getElementById('inbox-quota'); n && n !== document.body; n = n.parentElement) { if (n.hidden) n.hidden = false; if (getComputedStyle(n).display === 'none') n.style.display = 'block'; } return true; })()`);
                        await ev(`document.getElementById('inbox-quota').scrollIntoView({ block: 'center' }); true`);
                        await emit(`app_inbox_${w}_${theme}_${st}`, box('#inbox-quota'));
                    }
                }
            }
            await Emulation.setDeviceMetricsOverride({ width: 1500, height: 1400, deviceScaleFactor: 1, mobile: false });
            if (process.env.QUOTA_MOCK_B64) {
                const html = require('node:zlib').gunzipSync(Buffer.from(process.env.QUOTA_MOCK_B64, 'base64')).toString('utf8');
                await Page.navigate({ url: 'data:text/html;base64,' + Buffer.from(html).toString('base64') });
                await until(`!!document.querySelector('#r1 .quota')`, 'the mock');
                for (const theme of ['dark', 'light']) for (const st of ['normal', 'high']) {
                    await ev(`(() => { document.querySelector('[name=th][value=${theme}]').click(); document.querySelector('[name=st][value=${st}]').click(); return true; })()`);
                    for (const [w, key] of [['1280', 'w1280'], ['390', 'w390']]) {
                        await emit(`mock_usage_${w}_${theme}_${st}`, box(`#r2 .${key} .ucard`));
                        await emit(`mock_inbox_${w}_${theme}_${st}`, box(`#r1 .${key} .quota`));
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
