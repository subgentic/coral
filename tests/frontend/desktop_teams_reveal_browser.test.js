// Tasks #26605, #27667 (the approved Calm Tree list, A1): on the desktop Teams list a resting team row shows its chevron and nothing else on the right: ⋯ and the Open team page icon show on an open
// team and on a row under the pointer or holding the keyboard focus (opacity only, so nothing moves). The name opens and closes the agents; only the icon opens the Team page ("Open team page" is
// also the first item of ⋯); there is no Team page link under the agents. A phone's team rows have no icons. At 1280 and 390, dark and light. Isolated dev server, the harness's stand-in agents.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;
const { framesJs } = require('./helpers/wait');
const { TOUCH_AREA } = require('./helpers/touch_area');
const { setTheme } = require('./helpers/contrast');
const TEAMS = ['example-release-ops', 'example-checkout-api', 'example-mobile-shell'];
const add = `(() => { localStorage.removeItem('coral-phone-agents-view'); const m = window.__m; for (const id of Object.keys(m.agents)) delete m.agents[id];
    for (const team of ${JSON.stringify(TEAMS)}) for (const [i, name] of ['Orchestrator', 'Lead Dev', 'Verifier'].entries()) m.add(team + i, name, 3, { board_project: team, display_name: name, board_is_orchestrator: i === 0, sleeping: false, working: i === 1 });
    T.state.liveSessions = Object.values(m.agents).map(a => ({ ...m.entry(a), model: 'claude-opus-5-5', summary: a.name === 'Orchestrator' ? 'Final checks on release-checklist.md' : '' }));
    T.render.renderLiveSessions(T.state.liveSessions); return true; })()`;

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect({ phoneView: 'teams' });
    const { Input } = client;
    const shot = require('./helpers/browser_shot')(Page);
    const tools = i => ev(`(() => { const row = document.querySelectorAll('.desktop-team-row')[${i}], t = row.querySelector('.desktop-team-tools .group-kebab-btn'), cs = getComputedStyle(t), page = row.querySelector('.desktop-team-open-page'), f = row.querySelector('.desktop-team-fold');
        return { opacity: Number(cs.opacity), events: cs.pointerEvents, page: Number(getComputedStyle(page).opacity), fold: Number(getComputedStyle(f).opacity), open: row.classList.contains('is-open'), bottomLink: !!row.querySelector('.desktop-team-page') }; })()`);
    const settled = (i, shown) => waitFor(`(() => { const row = document.querySelectorAll('.desktop-team-row')[${i}]; return [row.querySelector('.desktop-team-tools .group-kebab-btn'), row.querySelector('.desktop-team-open-page')].every(t => Number(getComputedStyle(t).opacity) === ${shown ? 1 : 0}); })()`, `row ${i} tools ${shown ? 'shown' : 'hidden'}`, 4000);
    const moveTo = async sel => { const c = await ev(`(() => { const b = document.querySelector(${JSON.stringify(sel)}).getBoundingClientRect(); return { x: b.left + 20, y: b.top + 12 }; })()`); await Input.dispatchMouseEvent({ type: 'mouseMoved', x: c.x, y: c.y }); };
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        for (const theme of ['dark', 'light']) {
            await Emulation.setEmulatedMedia({ features: [{ name: 'prefers-color-scheme', value: theme }] });

            // desktop, 1280
            let at = `1280 px ${theme}: `;
            await Emulation.setDeviceMetricsOverride({ width: 1280, height: 900, deviceScaleFactor: 1, mobile: false }); await Emulation.setTouchEmulationEnabled({ enabled: false });
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install();
            await ev(`(() => { localStorage.setItem('coral-desktop-agent-view', 'teams'); localStorage.setItem('coral-show-summary', 'true'); localStorage.removeItem('coral-sidebar-width'); return true; })()`);
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install();
            await setTheme(ev, theme);
            await ev(add);
            await ev(`(() => { document.querySelector('#live-sessions-list').closest('.sidebar-section')?.classList.remove('collapsed'); return true; })()`); // the harness's Agents section starts folded
            await waitFor(`document.querySelectorAll('.desktop-team-row').length === 3 && !/Loading/.test(document.querySelector('.desktop-team-pulse')?.textContent || 'Loading')`, at + 'three team rows with their counts', 8000);
            await Input.dispatchMouseEvent({ type: 'mouseMoved', x: 900, y: 600 });
            await ev(`document.activeElement?.blur?.(), true`);
            await settled(0, false); await settled(1, false); await settled(2, false);
            let r = await tools(1);
            assert.ok(r.opacity === 0 && r.events === 'none' && r.page === 0, at + 'a resting row shows no ⋯ and no Open team page icon ' + JSON.stringify(r));
            assert.equal(r.fold, 1, at + 'the chevron is always shown ' + JSON.stringify(r));

            // a click on the name opens the roster (the row is open: its tools show) and does not open the Team page
            await ev(`document.querySelectorAll('.desktop-team-row [data-on-click="desktop-team-fold"]')[0].click(), true`);
            await waitFor(`document.querySelectorAll('.desktop-team-row')[0].classList.contains('is-open') && !!document.querySelector('.desktop-team-row .desktop-team-agents .session-group-item')`, at + 'a click on the name opens the team\'s agents', 6000);
            assert.ok(!(await ev(`!!document.querySelector('#team-page-view')?.getClientRects().length`)), at + 'the name does not open the Team page');
            await Input.dispatchMouseEvent({ type: 'mouseMoved', x: 900, y: 600 }); await ev(`document.activeElement?.blur?.(), true`);
            await settled(0, true); await settled(1, false);
            r = await tools(0);
            assert.ok(r.opacity === 1 && r.events === 'auto' && r.page === 1 && !r.bottomLink, at + 'an open team shows its tools, and has no Team page link under its agents ' + JSON.stringify(r));
            const t = await ev(`(() => { const row = document.querySelectorAll('.desktop-team-row')[0], k = row.querySelector('.desktop-team-tools .sidebar-kebab-btn'), f = row.querySelector('.desktop-team-fold'), g = row.querySelector('.desktop-team-grip'), kc = getComputedStyle(k), fc = getComputedStyle(f), muted = getComputedStyle(document.documentElement).getPropertyValue('--text-muted').trim();
                const r = e => e.getBoundingClientRect(), mid = e => (r(e).top + r(e).bottom) / 2;
                return { order: [...row.querySelectorAll('.desktop-team-line1 > button, .desktop-team-tools button.sidebar-kebab-btn, .desktop-team-tools > button')].map(b => b.dataset.onClick || (b.hasAttribute('data-team-grip') ? 'team-grip' : '')), gripOpacity: g ? Number(getComputedStyle(g).opacity) : null, glyph: f.querySelector('svg path').getAttribute('d'), level: Math.abs(mid(k) - mid(f)), gap: Math.round(r(f).left - r(k).right), kw: r(k).width, kh: r(k).height }; })()`);
            assert.deepEqual(t.order, ['desktop-team-open', 'desktop-team-page', 'team-grip', 'kebab-toggle', 'desktop-team-fold'], at + 'the name, the Open team page icon, the drag grip, ⋯, then the chevron ' + JSON.stringify(t));
            assert.equal(t.gripOpacity, 0, at + 'the drag grip stays quiet on an open team until hovered or focused ' + JSON.stringify(t));
            assert.ok(t.kw >= 21.5 && t.kh >= 23.5, at + '⋯ is a 22 x 24 px target ' + JSON.stringify(t));
            assert.equal(t.glyph, 'M5 9l7 7 7-7', at + 'an open team shows a ⌄ chevron ' + JSON.stringify(t));
            assert.ok(t.level <= 1 && t.gap >= 0 && t.gap <= 6, at + '⋯ and the chevron sit on one line, close together ' + JSON.stringify(t));

            // hover and keyboard focus reveal a resting row
            await moveTo('.desktop-team-row:nth-of-type(3) [data-on-click="desktop-team-open"]');
            const hovered = await ev(`[...document.querySelectorAll('.desktop-team-row')].findIndex(r => r.matches(':hover'))`);
            assert.ok(hovered > 0, at + 'the pointer is over a resting row ' + hovered);
            await settled(hovered, true);
            await shot(`desktop-teams-reveal-1280-${theme}`);
            await Input.dispatchMouseEvent({ type: 'mouseMoved', x: 900, y: 600 }); await settled(hovered, false);
            await ev(`document.querySelectorAll('.desktop-team-row .desktop-team-toggle')[2].focus(), true`);
            await settled(2, true);
            assert.ok((await tools(2)).events === 'auto', at + 'a row holding the keyboard focus shows its tools');
            await ev(`document.activeElement.blur(), true`); await settled(2, false);

            // ⋯: Open team page is its first item, above a line; it opens the Team page
            await ev(`document.querySelectorAll('.desktop-team-row')[0].querySelector('.sidebar-kebab-btn').click(), true`);
            await waitFor(`(() => { const m = document.querySelectorAll('.desktop-team-row')[0].querySelector('.sidebar-kebab-menu'); return m && m.style.display !== 'none'; })()`, at + 'the team menu opens', 4000);
            const menu = await ev(`(() => { const m = document.querySelectorAll('.desktop-team-row')[0].querySelector('.sidebar-kebab-menu'), kids = [...m.children].filter(e => e.getClientRects().length); return { first: kids[0]?.textContent.replace(/\\s+/g, ' ').trim(), act: kids[0]?.dataset.onClick, sep: kids[1]?.tagName + '.' + kids[1]?.className, second: kids[2]?.textContent.replace(/\\s+/g, ' ').trim(), pages: m.querySelectorAll('[data-on-click="desktop-team-page"]').length }; })()`);
            assert.ok(/Open team page$/.test(menu.first) && menu.act === 'desktop-team-page' && /^HR\.menu-sep/.test(menu.sep) && menu.pages === 1, at + 'Open team page is item 1, above a line ' + JSON.stringify(menu));
            assert.ok(/Team settings$/.test(menu.second) || /Needs you/.test(menu.second), at + 'then Needs you or Team settings ' + JSON.stringify(menu));
            await Input.dispatchMouseEvent({ type: 'mouseMoved', x: 900, y: 600 });
            await settled(0, true); // an open team keeps its tools while the pointer is elsewhere, so the open menu stays put
            await ev(`document.querySelectorAll('.desktop-team-row')[0].querySelector('.sidebar-kebab-menu [data-on-click="desktop-team-page"]').click(), true`);
            await waitFor(`!!document.querySelector('#team-page-view')?.getClientRects().length && T.state.selectedTeam === '${TEAMS[0]}'`, at + 'Open team page opens the Team page', 6000);

            // the chevron closes the open team again
            await ev(`document.querySelectorAll('.desktop-team-row')[0].querySelector('.desktop-team-fold').click(), true`);
            await ev(framesJs(2));
            await shot(`desktop-teams-rest-1280-${theme}`);

            // Phone, 390: the shared team row exposes three touch-sized actions.
            at = `390 px ${theme}: `;
            await Emulation.setDeviceMetricsOverride({ width: 390, height: 844, deviceScaleFactor: 1, mobile: true }); await Emulation.setTouchEmulationEnabled({ enabled: true });
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install();
            await setTheme(ev, theme);
            await ev(add);
            await waitFor(`document.querySelectorAll('#mobile-session-list .desktop-team-row').length === 3`, at + 'three team rows', 6000);
            const phone = await ev(`[...document.querySelectorAll('#mobile-session-list .desktop-team-row')].map(r => [...r.querySelectorAll('.desktop-team-fold,.desktop-team-open-page,.desktop-team-tools .sidebar-kebab-btn')].filter(b => b.getClientRects().length && b.getBoundingClientRect().width >= 44 && b.getBoundingClientRect().height >= 44).length)`);
            assert.deepEqual(phone, [3, 3, 3], at + 'phone team rows expose the three named 44px actions ' + JSON.stringify(phone));
            await shot(`desktop-teams-reveal-390-${theme}`);
        }
    } finally { await client.close(); }
    console.log('PASS desktop Teams rows: no icons at rest; ⋯ and › on the selected, hovered and focused row; Open team page in ⋯; phone rows with three touch-sized actions (1280, 390, dark and light)');
})().catch(e => { console.error(e); process.exit(1); });
