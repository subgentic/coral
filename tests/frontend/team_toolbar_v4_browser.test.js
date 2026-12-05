// Task #22446 (Gemini MUST-13, team mock v4's toolbar): the team toolbar's search field leads with the magnifier and its text starts past it; on a computer the pill strip is the field's 32 px, not 34; on a phone the
// Agents tab is the mock's sub-bar, [All N ▾] then [Working N] on one line, under a bar that says + Agent, with no search field, and pressing Working shows the working agents. The board's /status is stubbed: two working agents, one waiting. 1280 and 390.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const { install: installTP, seed, openTeam } = require('./helpers/team_page');
const BASE = require('./test_base').BASE;
const { removeBoards } = require('./helpers/board_cleanup');
const TEAM = `qa-tbv4-${Date.now() % 100000}`;

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const { settle, coralReady } = require('./helpers/wait').bind(ev);
    const box = sel => ev(`(() => { const e = document.querySelector(${JSON.stringify(sel)}); if (!e || !e.getClientRects().length) return null; const r = e.getBoundingClientRect(); return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, h: r.height, w: r.width }; })()`);
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        for (const [w, mobile] of [[1280, false], [390, true]]) {
            const at = `${w} px: `;
            await Emulation.setDeviceMetricsOverride({ width: w, height: 900, deviceScaleFactor: 1, mobile }); await Emulation.setTouchEmulationEnabled(mobile ? { enabled: true, maxTouchPoints: 5 } : { enabled: false });
            await Emulation.setEmitTouchEventsForMouse(mobile ? { enabled: true, configuration: 'mobile' } : { enabled: false });
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(); await installTP(ev);
            await seed(ev, TEAM);
            await ev(`(() => { const R = window.fetch.bind(window); window.fetch = (u, o = {}) => { const url = new URL(String(u), location.origin);
                if (url.pathname === '/api/board/${TEAM}/status') { const a = (name, availability) => ({ name, subscriber_id: name, role: 'Dev', agent_type: 'claude', availability, available: availability !== 'busy', reason: '', tasks: [] });
                    const agents = [a('Zed', 'busy'), a('Amy', 'busy'), a('Bob', 'waiting')];
                    return Promise.resolve(new Response(JSON.stringify({ agents, summary: { total: 3, available: 1 } }), { status: 200, headers: { 'content-type': 'application/json' } })); }
                return R(u, o); }; return true; })()`);
            await openTeam(ev, waitFor, TEAM); await settle(400);
            await ev(`(() => { const t = window.__tp.tabs().find(x => window.__tp.tabLabel(x) === 'Agents'); t.click(); return true; })()`);
            await waitFor(`[...document.querySelectorAll('.ir-row')].filter(r => r.getClientRects().length).length === 3 && !!document.querySelector('#team-agents-search')`, `${at}the three agents and the toolbar`, 8000);
            const row = '.team-panel .team-toolbar-row:has(#team-agents-search)';
            if (!mobile) {
                // The magnifier: drawn in the field, before its text.
                const icon = await ev(`(() => { const wrap = document.querySelector('${row} > .list-bar-search-wrap'), q = wrap.querySelector('.list-bar-search'), s = getComputedStyle(wrap, '::before'), r = q.getBoundingClientRect();
                    return { content: s.content, w: parseFloat(s.width), h: parseFloat(s.height), left: parseFloat(s.left), pad: parseFloat(getComputedStyle(q).paddingInlineStart), fieldH: r.height }; })()`);
                assert.ok(icon.content === '""' && icon.w >= 8 && icon.h >= 8 && icon.left >= 0, `${at}the search field leads with the magnifier (task #22605's shared one): ${JSON.stringify(icon)}`);
                assert.ok(icon.pad >= icon.left + icon.w + 4, `${at}the field's text starts past the magnifier: ${JSON.stringify(icon)}`);
                // 32 px: the field and the State menu's button (task #24554: the menu took the pill strip's place, at the strip's 32 px).
                const strip = await box(`${row} > .filter-menu > .filter-menu-btn`), field = await box(`${row} .list-bar-search`);
                assert.ok(strip && field && Math.abs(strip.h - 32) < 0.5 && Math.abs(field.h - 32) < 0.5, `${at}the State menu and the field are both 32 px: ${JSON.stringify({ strip, field })}`);
                assert.ok(Math.abs((strip.top + strip.bottom) - (field.top + field.bottom)) < 1, `${at}the menu and the field share a centre line`);
            } else {
                // task #24554: the phone's Agents sub-bar is the one State menu ("Show: All", 44 px, inside the phone) in place of task #22665's [All 3 ▾] [Working 2]; picking Working shows the working agents
                const p = await ev(`(() => { const r = document.querySelector('${row}'), shown = e => !!e && e.getClientRects().length > 0, w = r.querySelector('.filter-menu'), btn = w && w.querySelector('.filter-menu-btn'), b = e => e.getBoundingClientRect();
                    return { search: shown(r.querySelector('.list-bar-search-wrap')), label: btn && btn.getAttribute('aria-label'), choices: w ? [...w.querySelectorAll('[role=menuitemcheckbox]')].map(i => i.querySelector('.more-item-label').textContent + ' ' + (i.querySelector('.menu-item-count')?.textContent || '')) : [],
                        h: btn ? Math.round(b(btn).height) : 0, add: getComputedStyle(document.getElementById('team-page-add-agent'), '::before').content, title: Math.round(document.getElementById('team-page-title').getBoundingClientRect().width),
                        fits: r.scrollWidth <= r.clientWidth + 1 && r.getBoundingClientRect().right <= innerWidth + 1, pills: !!r.querySelector('.team-tb-pills, .team-tb-select') }; })()`);
                assert.equal(p.search, false, `${at}no search field in the phone's sub-bar (mock v4): ${JSON.stringify(p)}`);
                assert.ok(/: All$/.test(p.label || '') && !p.pills, `${at}the state is one menu that says All, no pills nor select: ${JSON.stringify(p)}`);
                assert.ok(p.choices.includes('All 3') && p.choices.includes('Working 2'), `${at}its choices have their counts (All 3, Working 2): ${JSON.stringify(p)}`);
                assert.ok(p.add === '"+ Agent"' && p.title >= 80, `${at}a 390 px phone's bar says + Agent in words and keeps the name (the compact + is for less room): ${JSON.stringify(p)}`);
                assert.ok(p.fits && p.h >= 44, `${at}inside the phone, a 44 px touch target: ${JSON.stringify(p)}`);
                await ev(`document.querySelector('${row} > .filter-menu [data-filter="working"]').click(); true`);
                await waitFor(`[...document.querySelectorAll('.ir-row')].filter(r => r.getClientRects().length).length === 2`, `${at}Working shows the two working agents`, 5000);
                assert.equal(await ev(`document.querySelector('${row} > .filter-menu [data-filter="working"]').getAttribute('aria-checked')`), 'true', `${at}Working is ticked`);
            }
        }
        console.log('PASS the team toolbar: the magnifier in the search field, a 32 px State menu on a computer, and a phone\'s Agents sub-bar of one State menu with no search field (task #24554)');
    } finally { await removeBoards(ev, [TEAM]).catch(() => { }); await client.close(); }
})().catch(e => { console.error('FAIL', e); process.exit(1); });
