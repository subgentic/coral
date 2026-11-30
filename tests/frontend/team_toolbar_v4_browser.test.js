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
                // 32 px: the field, the pill strip and its pills.
                const strip = await box(`${row} > .team-tb-pills > .goals-chips`), field = await box(`${row} .list-bar-search`), pill = await box(`${row} > .team-tb-pills .goals-chip`);
                assert.ok(strip && field && Math.abs(strip.h - 32) < 0.5 && Math.abs(field.h - 32) < 0.5 && pill.h <= 32, `${at}the strip and the field are both 32 px: ${JSON.stringify({ strip, field, pill })}`);
                assert.ok(Math.abs((strip.top + strip.bottom) - (field.top + field.bottom)) < 1, `${at}the strip and the field share a centre line`);
            } else {
                // task #22665 (mock v4): [All 3 ▾] is the All chip, the face of the transparent state select laid over it (44 px tall); [Working 2] is the one other pill, its ::after the 44 px target
                const p = await ev(`(() => { const r = document.querySelector('${row}'), shown = e => !!e && e.getClientRects().length > 0, sel = r.querySelector('.team-tb-select'), pills = [...r.querySelectorAll('.team-tb-pills .goals-chip')].filter(shown), face = pills.find(e => e.dataset.filter === 'all'), work = pills.find(e => e.dataset.filter === 'working'), b = e => e.getBoundingClientRect();
                    const p = { search: shown(r.querySelector('.list-bar-search-wrap')), select: sel ? sel.options[sel.selectedIndex].textContent : null, pills: pills.map(e => e.textContent.trim()),
                        allFirst: !!face && !!work && b(face).right <= b(work).left + 1, add: getComputedStyle(document.getElementById('team-page-add-agent'), '::before').content, title: Math.round(document.getElementById('team-page-title').getBoundingClientRect().width),
                        over: !!sel && !!face && Math.abs(b(sel).left - b(face).left) < 1 && Math.abs((b(sel).top + b(sel).bottom) - (b(face).top + b(face).bottom)) < 2 && b(sel).width >= b(face).width - 1,
                        oneLine: !!face && !!work && Math.abs((b(face).top + b(face).bottom) - (b(work).top + b(work).bottom)) < 2, fits: r.scrollWidth <= r.clientWidth + 1 && r.getBoundingClientRect().right <= innerWidth + 1,
                        hs: pills.map(e => Math.round(b(e).height)), selH: sel ? Math.round(b(sel).height) : 0, workTarget: work ? Math.round(b(work).height - 2 * parseFloat(getComputedStyle(work, '::after').top || 0)) : 0, selW: face ? Math.round(b(face).width) : 0,
                        marked: face ? getComputedStyle(face).borderTopColor : null, workBorder: work ? getComputedStyle(work).borderTopColor : null }; p.tall = p.selH >= 44 && p.workTarget >= 44; return p; })()`);
                assert.equal(p.search, false, `${at}no search field in the phone's sub-bar (mock v4): ${JSON.stringify(p)}`);
                assert.equal(p.select, 'All 3', `${at}[All 3 ▾] is the state select's choice: ${JSON.stringify(p)}`);
                assert.deepEqual(p.pills, ['All 3', 'Working 2'], `${at}[All 3 ▾] then [Working 2], the two pills shown: ${JSON.stringify(p)}`);
                assert.ok(p.allFirst && p.over, `${at}[All 3 ▾] comes first, then [Working 2], as the mock, and the select lies over the All chip: ${JSON.stringify(p)}`);
                assert.ok(p.add === '"+ Agent"' && p.title >= 80, `${at}a 390 px phone's bar says + Agent in words and keeps the name (the compact + is for less room): ${JSON.stringify(p)}`);
                assert.ok(p.selW > 0 && p.selW <= 120, `${at}[All 3 ▾] is a compact pill as wide as its words, not a wide box (mock v4): ${JSON.stringify(p)}`);
                const accent = await ev(`(() => { const d = document.createElement('i'); d.style.color = 'var(--accent)'; document.body.append(d); const c = getComputedStyle(d).color; d.remove(); return c; })()`);
                assert.ok(p.marked === accent && p.workBorder !== accent, `${at}All is the view shown, so [All 3 ▾] is marked in the accent (Working is not pressed yet): ${JSON.stringify(p)}`);
                assert.ok(p.oneLine && p.fits && p.tall, `${at}one line, inside the phone, 44 px touch targets: ${JSON.stringify(p)}`);
                await ev(`document.querySelector('${row} > .team-tb-pills .goals-chip[data-filter="working"]').click(); true`);
                await waitFor(`[...document.querySelectorAll('.ir-row')].filter(r => r.getClientRects().length).length === 2`, `${at}Working shows the two working agents`, 5000);
                assert.equal(await ev(`document.querySelector('${row} > .team-tb-pills .goals-chip[data-filter="working"]').getAttribute('aria-pressed')`), 'true', `${at}Working is pressed`);
            }
        }
        console.log('PASS the team toolbar as mock v4: the magnifier in the search field, a 32 px strip on a computer, and a phone\'s Agents sub-bar [All 3 ▾] [Working 2] with no search field');
    } finally { await removeBoards(ev, [TEAM]).catch(() => { }); await client.close(); }
})().catch(e => { console.error('FAIL', e); process.exit(1); });
