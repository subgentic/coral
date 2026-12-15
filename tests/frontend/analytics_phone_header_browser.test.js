// Analytics on a phone, one header row (task #26221's report, proposal #6, task #26251): at 390x844 and 360x780 the Overview's chrome is one 48 px header
// (the arrow, the title with the Updated time as its subtitle, a refresh icon button, a ⋯ holding Export CSV and About this page) and one strip of chips
// (Last 24h, All teams, Group: All) that scrolls sideways, about 96 px in all where it was 293, so Total cost, Burn rate and Requests are above the fold.
// The ⋯'s items do what the old buttons did; 1280 is as it was. Touch emulation, stubbed answers, isolated dev server over CDP; CORAL_SCREENSHOT_DIR keeps a shot.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;
const { coralReady, waitStable } = require('./helpers/wait');
const { TOUCH_AREA } = require('./helpers/touch_area');

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    // #26350: wait for actual chart/layout and finite transitions; the live dot intentionally pulses forever.
    const settled = () => waitStable(ev, `(() => { const root = document.getElementById('cost-dashboard-view'); if (!root || root.getAnimations({ subtree: true }).some(a => a.playState === 'running' && a.effect?.getTiming().iterations !== Infinity && a.effect?.target?.getClientRects().length)) return null; return [...root.querySelectorAll('*')].filter(e => e.getClientRects().length && !e.classList.contains('cost-live-dot')).map(e => { const r = e.getBoundingClientRect(); return [e.tagName, r.x, r.y, r.width, r.height, e.matches('svg') ? e.innerHTML : '']; }); })()`, 'Analytics chart and layout', 120, { timeout: 8000, accept: rows => !!rows?.length });
    const shot = async name => { const d = process.env.CORAL_SCREENSHOT_DIR; if (!d) return; fs.mkdirSync(d, { recursive: true }); await settled(); fs.writeFileSync(`${d}/${name}.png`, Buffer.from((await Page.captureScreenshot({ format: 'png' })).data, 'base64')); };
    const stub = () => ev(`(() => { const R = window.fetch; const json = b => Promise.resolve(new Response(JSON.stringify(b), { headers: { 'content-type': 'application/json' } })); window.__sumReads = 0;
        window.fetch = (u, o) => { const url = String(u && u.url || u);
            if (url.includes('/api/token-usage/summary')) { window.__sumReads++; return json({ totals: { input_tokens: 10000, output_tokens: 2000, cost_usd: 4, num_requests: 52 }, by_model: [], by_thinking: [], by_agent_type: [], by_agent: [] }); }
            if (url.includes('/api/token-usage/by-team')) return json({ teams: [] });
            if (url.includes('/api/token-usage/by-branch')) return json({ branches: [] });
            if (url.includes('/api/token-usage/timeseries')) return json({ buckets: [] });
            return R(u, o); }; return true; })()`);
    const box = `(e => { if (!e || !e.getClientRects().length) return null; const r = e.getBoundingClientRect(); return { l: Math.round(r.left), t: Math.round(r.top), r: Math.round(r.right), b: Math.round(r.bottom), w: Math.round(r.width), h: Math.round(r.height) }; })`;
    const shown = sel => `(e => !!e && e.getClientRects().length > 0 && getComputedStyle(e).visibility !== 'hidden')(document.querySelector(${JSON.stringify(sel)}))`;
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        await Emulation.setEmulatedMedia({ features: [{ name: 'pointer', value: 'coarse' }, { name: 'hover', value: 'none' }] });
        await Emulation.setTouchEmulationEnabled({ enabled: true, maxTouchPoints: 5 });
        for (const [W, H] of [[390, 844], [360, 780]]) {
            await Emulation.setDeviceMetricsOverride({ width: W, height: H, deviceScaleFactor: 2, mobile: true });
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev);
            await stub(); await ev(`window.switchNavTab('tokens'); true`);
            await waitFor(`document.getElementById('cost-total-cost')?.textContent === '$4.00'`, `${W}: the summary`, 15000);
            await ev(`import((window.__coralStatic || '/static/') + 'analytics_views.js').then(m => m.selectView('overview')).then(() => true)`);
            await waitFor(`document.getElementById('cost-dashboard-view').hasAttribute('data-phone-item') && ${shown('#cost-view-title')}`, `${W}: the Overview screen`, 8000);
            await settled();
            const m = await ev(`(() => { const B = ${box}, q = s => document.querySelector(s);
                return { head: B(q('#cost-dashboard-view .cost-header-left')), back: B(q('#cost-dashboard-view .cost-phone-back')), backWords: B(q('#cost-dashboard-view .cost-phone-back > span')), title: B(q('#cost-view-title')), refresh: B(q('#cost-dashboard-view .cost-phone-refresh')), more: B(q('#cost-dashboard-view .cost-phone-more')),
                    updated: B(q('#cost-live-indicator')), titleFs: parseFloat(getComputedStyle(q('#cost-view-title')).fontSize), updFs: parseFloat(getComputedStyle(q('#cost-live-indicator')).fontSize),
                    strip: B(q('#cost-dashboard-view .cost-header-actions')), stripOx: getComputedStyle(q('#cost-dashboard-view .cost-header-actions')).overflowX,
                    chips: ['#cost-time-range', '#cost-team', '#cost-group-pick'].map(s => { const e = q(s), v = e && e.classList.contains('team-picker-native') ? e.nextElementSibling : e; return v && v.getClientRects().length ? { box: B(v), text: e.options[e.selectedIndex]?.label, touch: (${TOUCH_AREA})(v) } : null; }),
                    total: B(q('#cost-dashboard-view .an-tile-lead')), burn: B(q('#cost-dashboard-view .cost-card-burn')), req: B(q('#cost-total-requests')?.closest('.an-tile')), nav: B(q('#phone-nav')),
                    view: B(q('#cost-dashboard-view')), sideways: document.documentElement.scrollWidth - innerWidth }; })()`);
            const tag = `${W}x${H}`;
            // one 48 px header: the arrow, the title, the refresh icon and the ⋯ on one line, the arrow's words a name only
            assert.ok(m.head && m.back && m.title && m.refresh && m.more, `${tag}: the header's arrow, title, refresh and ⋯ show: ` + JSON.stringify(m));
            assert.ok(m.head.h <= 49, `${tag}: the header is one 48 px row, not ${m.head.h}: ` + JSON.stringify(m.head));
            for (const [k, b] of Object.entries({ back: m.back, title: m.title, refresh: m.refresh, more: m.more })) assert.ok(b.t >= m.head.t - 1 && b.b <= m.head.b + 1, `${tag}: the ${k} is in the header row: ` + JSON.stringify({ head: m.head, [k]: b }));
            assert.ok(m.back.l < m.title.l && m.title.r <= m.refresh.l && m.refresh.r <= m.more.l && m.more.r <= W, `${tag}: arrow, title, refresh, ⋯ from left to right: ` + JSON.stringify(m));
            for (const [k, b] of Object.entries({ back: m.back, refresh: m.refresh, more: m.more })) assert.ok(b.w >= 44 && b.h >= 44, `${tag}: the ${k} is a 44 px target: ` + JSON.stringify(b));
            assert.ok(!m.backWords || m.backWords.w <= 1, `${tag}: the arrow draws no words ("Analytics" stays its name): ` + JSON.stringify(m.backWords));
            assert.equal(await ev(`document.querySelector('#cost-dashboard-view .cost-phone-back').textContent.trim()`), '← Analytics', `${tag}: the way back is still named`);
            assert.ok(m.updated && m.updated.t >= m.title.b - 2 && m.updated.b <= m.head.b + 1 && m.updFs < m.titleFs, `${tag}: the Updated time is the title's small subtitle, inside the header: ` + JSON.stringify({ updated: m.updated, title: m.title, head: m.head, fs: [m.titleFs, m.updFs] }));
            assert.equal(await ev(shown('#cost-view-question')), false, `${tag}: no question line on a phone`);
            assert.equal(await ev(shown('#cost-view-info')), false, `${tag}: the title's (i) is the ⋯'s About this page`);
            assert.equal(await ev(shown('#cost-dashboard-view .cost-header-actions > [data-on-click="cost-refresh"]')), false, `${tag}: no half-width Refresh button`);
            assert.equal(await ev(shown('#cost-export')), false, `${tag}: no half-width Export CSV button`);
            assert.equal(await ev(shown('#cost-group-bar')), false, `${tag}: no Group by row (it is a chip)`);
            // one strip of chips, on one line, scrolling sideways
            assert.ok(m.strip && m.strip.h <= 44 && m.strip.t >= m.head.b && m.stripOx === 'auto', `${tag}: one chip strip under the header, 44 px or less, scrolling sideways: ` + JSON.stringify({ strip: m.strip, ox: m.stripOx }));
            assert.deepEqual(m.chips.map(c => c && c.text), ['Last 24h', 'All teams', 'Group: All'], `${tag}: the chips say Last 24h, All teams, Group: All`);
            assert.ok(m.chips.every(c => Math.abs(c.box.t - m.chips[0].box.t) <= 1 && c.box.h <= 44 && c.touch.h >= 43.5), `${tag}: the chips are one line of 44 px targets: ` + JSON.stringify(m.chips));
            assert.ok(m.chips[0].box.l >= m.total.l - 7 && m.chips[0].box.l <= m.total.l + 1, `${tag}: the strip starts at the page's left edge, under the tiles' edge: ` + JSON.stringify({ first: m.chips[0].box, total: m.total }));
            // about 96 px of chrome: the three first tiles above the fold, nothing wider than the screen
            assert.ok(m.total.t - m.view.t <= 112, `${tag}: Total cost starts within about 96 px of the top, not ${m.total.t - m.view.t}: ` + JSON.stringify({ view: m.view, total: m.total }));
            const fold = m.nav ? m.nav.t : H;
            assert.ok(m.burn.b <= fold && m.req.b <= fold, `${tag}: Total cost, Burn rate and Requests are above the fold (${fold}): ` + JSON.stringify({ total: m.total, burn: m.burn, req: m.req }));
            assert.ok(m.sideways <= 0, `${tag}: no sideways scroll: ${m.sideways}`);
            await shot(`analytics-header-${W}`);
            if (W === 390) {
                // the chips work: a Group pick opens that grouping, All comes back to the Overview
                await ev(`(() => { const s = document.getElementById('cost-group-pick'); s.value = 'model'; s.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`);
                await waitFor(`document.getElementById('cost-dashboard-view')?.dataset.view === 'model' && document.getElementById('cost-group-pick').options[document.getElementById('cost-group-pick').selectedIndex].label === 'Group: Model'`, 'Group: Model opens the grouping', 6000);
                await ev(`(() => { const s = document.getElementById('cost-group-pick'); s.value = 'all'; s.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`);
                await waitFor(`document.getElementById('cost-dashboard-view')?.dataset.view === 'overview'`, 'Group: All is the Overview', 6000);
                await ev(`(() => { const s = document.getElementById('cost-time-range'); s.value = 'week'; s.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`);
                await waitFor(`document.getElementById('cost-time-range').options[document.getElementById('cost-time-range').selectedIndex].label === 'Last 7d'`, 'the Period chip says Last 7d', 6000);
                await ev(`(() => { const s = document.getElementById('cost-time-range'); s.value = 'day'; s.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`);
                // the refresh icon reads again
                const before = await ev('window.__sumReads');
                await ev(`document.querySelector('#cost-dashboard-view .cost-phone-refresh').click(); true`);
                await waitFor(`window.__sumReads > ${before}`, 'the refresh icon reads the page again', 6000);
                // the ⋯: Export CSV and About this page, each doing what the old control did
                await ev(`document.querySelector('#cost-dashboard-view .cost-phone-more').click(); true`);
                await waitFor(`(m => !!m && !m.hidden && m.getClientRects().length > 0)(document.getElementById('cost-phone-menu'))`, 'the ⋯ menu opens', 4000);
                const menu = await ev(`(() => { const m = document.getElementById('cost-phone-menu'), r = m.getBoundingClientRect(); return { items: [...m.querySelectorAll('[role=menuitem]')].filter(e => !e.hidden).map(e => e.textContent.trim()), r: Math.round(r.right), l: Math.round(r.left), expanded: document.querySelector('.cost-phone-more').getAttribute('aria-expanded') }; })()`);
                assert.deepEqual(menu.items, ['Export CSV', 'About this page'], 'the ⋯ holds Export CSV and About this page: ' + JSON.stringify(menu));
                assert.ok(menu.l >= 0 && menu.r <= W && menu.expanded === 'true', 'the menu is on the screen and the ⋯ says it is open: ' + JSON.stringify(menu));
                await shot('analytics-header-390-menu');
                await ev(`[...document.querySelectorAll('#cost-phone-menu [role=menuitem]')].find(e => e.textContent.trim() === 'Export CSV').click(); true`);
                await waitFor(`[...document.querySelectorAll('dialog[open], [role=dialog]')].some(d => d.getClientRects().length && /CSV|Export/i.test(d.textContent))`, 'Export CSV opens the export chooser', 6000);
                await ev(`(() => { for (const d of document.querySelectorAll('dialog[open]')) d.close(); document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); return true; })()`);
                await waitFor(`![...document.querySelectorAll('dialog[open]')].some(d => /Export/i.test(d.textContent))`, 'the chooser closes', 4000);
                await ev(`document.querySelector('#cost-dashboard-view .cost-phone-more').click(); true`);
                await waitFor(`!document.getElementById('cost-phone-menu').hidden`, 'the ⋯ menu opens again', 4000);
                await ev(`[...document.querySelectorAll('#cost-phone-menu [role=menuitem]')].find(e => e.textContent.trim() === 'About this page').click(); true`);
                await waitFor(`[...document.querySelectorAll('dialog[open], [role=dialog]')].some(d => d.getClientRects().length && /Overview/.test(d.textContent))`, 'About this page opens the Overview\'s info', 6000);
                await ev(`(() => { for (const d of document.querySelectorAll('dialog[open]')) d.close(); return true; })()`);
            }
        }
        // 1280 is as it was: the bar's Refresh and Export CSV, the question, the Group by row; none of the phone's controls
        await Emulation.setTouchEmulationEnabled({ enabled: false }); await Emulation.setEmulatedMedia({ features: [] });
        await Emulation.setDeviceMetricsOverride({ width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
        await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev);
        await stub(); await ev(`window.switchNavTab('tokens'); true`);
        await waitFor(`document.getElementById('cost-total-cost')?.textContent === '$4.00'`, '1280: the summary', 15000);
        await ev(`import((window.__coralStatic || '/static/') + 'analytics_views.js').then(m => m.selectView('overview')).then(() => true)`);
        await waitFor(shown('#cost-group-bar'), '1280: the Group by row', 6000);
        const d = await ev(`({ refresh: ${shown('.cost-header-actions > [data-on-click="cost-refresh"]')}, exp: ${shown('#cost-export')}, q: ${shown('#cost-view-question')}, phoneRefresh: ${shown('.cost-phone-refresh')}, more: ${shown('.cost-phone-more')}, pick: ${shown('#cost-group-pick')}, period: document.getElementById('cost-time-range').options[document.getElementById('cost-time-range').selectedIndex].label })`);
        assert.deepEqual(d, { refresh: true, exp: true, q: true, phoneRefresh: false, more: false, pick: false, period: 'Last 24 hours' }, '1280: the page bar as it was');
        console.log('PASS analytics_phone_header: one 48 px header and one chip strip at 390 and 360; the ⋯ and chips work; 1280 unchanged');
    } finally { await client.close(); }
})().catch(e => { console.error(e); process.exit(1); });
