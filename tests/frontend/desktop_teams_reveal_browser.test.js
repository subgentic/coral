// Task #26605, the Operator's approved mock Option 1 ("Hover, focus, or selected reveal", task #26591): on the desktop Teams list a resting team row shows no icons; the selected row,
// a row under the pointer or holding the keyboard focus, and an open team show a muted ⋯ and ›. The people icon is gone: "Open team page" is the first item of ⋯ (and the open roster's
// "Team page ›" stays). One click on the row still opens the Orchestrator, one on › still opens the roster; each control is a 44 px target. A phone's team rows have no icons.
// At 1280 and 390, dark and light. Isolated dev server, the harness's stand-in agents. Screenshots (browser_shot) are the build side of the Operator's side-by-side.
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
    const tools = i => ev(`(() => { const row = document.querySelectorAll('.desktop-team-row')[${i}], t = row.querySelector('.desktop-team-tools .group-kebab-btn'), cs = getComputedStyle(t), head = row.querySelector('.desktop-team-head');
        return { opacity: Number(cs.opacity), events: cs.pointerEvents, pad: parseFloat(getComputedStyle(head).paddingRight), selected: row.classList.contains('is-selected'), people: [...row.querySelectorAll('.desktop-team-page-icon, .desktop-team-line .material-icons')].filter(e => !e.closest('.sidebar-kebab-menu')).length }; })()`);
    const settled = (i, shown) => waitFor(`(() => { const row = document.querySelectorAll('.desktop-team-row')[${i}]; return [row.querySelector('.desktop-team-tools .group-kebab-btn'), row.querySelector('.desktop-team-fold')].every(t => Number(getComputedStyle(t).opacity) === ${shown ? 1 : 0}); })()`, `row ${i} tools ${shown ? 'shown' : 'hidden'}`, 4000);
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
            assert.equal(r.people, 0, at + 'no people icon on a team row ' + JSON.stringify(r));
            assert.ok(r.opacity === 0 && r.events === 'none', at + 'a resting row shows no icons ' + JSON.stringify(r));
            assert.equal(r.pad, 0, at + "a resting row's name has the row's full width " + JSON.stringify(r));

            // the selected row (its Orchestrator is open) shows ⋯ and ›
            await ev(`document.querySelectorAll('.desktop-team-row [data-on-click="desktop-team-open"]')[0].click(), true`);
            await waitFor(`document.querySelectorAll('.desktop-team-row')[0].classList.contains('is-selected') && !!document.querySelector('#live-session-view')?.getClientRects().length`, at + 'a click on the row opens its Orchestrator and selects it', 6000);
            await Input.dispatchMouseEvent({ type: 'mouseMoved', x: 900, y: 600 }); await ev(`document.activeElement?.blur?.(), true`);
            await settled(0, true); await settled(1, false);
            r = await tools(0);
            assert.ok(r.opacity === 1 && r.events === 'auto' && r.pad >= 88, at + 'the selected row shows its tools and its name stops before them ' + JSON.stringify(r));
            const t = await ev(`(() => { const row = document.querySelectorAll('.desktop-team-row')[0], k = row.querySelector('.desktop-team-tools .sidebar-kebab-btn'), f = row.querySelector('.desktop-team-fold'), kc = getComputedStyle(k), fc = getComputedStyle(f), muted = getComputedStyle(document.documentElement).getPropertyValue('--text-muted').trim();
                return { kebab: (${TOUCH_AREA})(k), fold: (${TOUCH_AREA})(f), order: [...row.querySelectorAll('.desktop-team-line > button, .desktop-team-tools button.sidebar-kebab-btn, .desktop-team-tools > button')].map(b => b.dataset.onClick), kc: kc.color, fc: fc.color, glyph: f.querySelector('svg path')?.getAttribute('d') || f.textContent.trim(), gap: Math.round(f.querySelector('svg')?.getBoundingClientRect().left - k.querySelector('svg').getBoundingClientRect().right), level: (() => { const m = e => { const b = e.getBoundingClientRect(); return (b.top + b.bottom) / 2; }; return Math.abs(m(f.querySelector('svg') || f) - m(k.querySelector('svg'))); })() }; })()`);
            assert.deepEqual(t.order, ['desktop-team-open', 'kebab-toggle', 'desktop-team-fold'], at + 'the row, then ⋯, then › ' + JSON.stringify(t));
            assert.ok(t.kebab.w >= 43.5 && t.kebab.h >= 43.5 && t.fold.w >= 43.5 && t.fold.h >= 43.5, at + '⋯ and › are 44 px targets ' + JSON.stringify(t));
            assert.equal(t.glyph, 'M9 5l7 7-7 7', at + 'the fold is a › chevron drawn the size of the dots ' + JSON.stringify(t));
            assert.ok(t.level <= 1, at + '⋯ and › sit on one line (the Operator: "maybe it\'s the height offset") ' + JSON.stringify(t));
            assert.ok(t.gap >= 0 && t.gap <= 14, at + '⋯ sits close to › (the Operator: "slide it a bit closer to the chevron") ' + JSON.stringify(t));

            // hover and keyboard focus reveal a resting row
            await moveTo('.desktop-team-row:nth-of-type(3) [data-on-click="desktop-team-open"]');
            const hovered = await ev(`[...document.querySelectorAll('.desktop-team-row')].findIndex(r => r.matches(':hover'))`);
            assert.ok(hovered > 0, at + 'the pointer is over a resting row ' + hovered);
            await settled(hovered, true);
            await shot(`desktop-teams-reveal-1280-${theme}`);
            await Input.dispatchMouseEvent({ type: 'mouseMoved', x: 900, y: 600 }); await settled(hovered, false);
            await ev(`document.querySelectorAll('.desktop-team-row [data-on-click="desktop-team-open"]')[2].focus(), true`);
            await settled(2, true);
            assert.ok((await tools(2)).events === 'auto', at + 'a row holding the keyboard focus shows its tools');
            await ev(`document.activeElement.blur(), true`); await settled(2, false);

            // ⋯: Open team page is its first item, above a line; it opens the Team page
            await ev(`document.querySelectorAll('.desktop-team-row')[0].querySelector('.sidebar-kebab-btn').click(), true`);
            await waitFor(`(() => { const m = document.querySelectorAll('.desktop-team-row')[0].querySelector('.sidebar-kebab-menu'); return m && m.style.display !== 'none'; })()`, at + 'the team menu opens', 4000);
            const menu = await ev(`(() => { const m = document.querySelectorAll('.desktop-team-row')[0].querySelector('.sidebar-kebab-menu'), kids = [...m.children].filter(e => e.getClientRects().length); return { first: kids[0]?.textContent.replace(/\\s+/g, ' ').trim(), act: kids[0]?.dataset.onClick, sep: kids[1]?.tagName + '.' + kids[1]?.className, second: kids[2]?.textContent.replace(/\\s+/g, ' ').trim(), pages: m.querySelectorAll('[data-on-click="desktop-team-page"]').length }; })()`);
            assert.ok(/Open team page$/.test(menu.first) && menu.act === 'desktop-team-page' && /^HR\.menu-sep/.test(menu.sep) && menu.pages === 1, at + 'Open team page is item 1, above a line ' + JSON.stringify(menu));
            assert.ok(/Team settings$/.test(menu.second) || /Needs you/.test(menu.second), at + 'then Needs you or Team settings ' + JSON.stringify(menu));
            await moveTo('#live-session-view');
            await settled(0, true); // the selected row keeps its tools while the pointer is elsewhere, so the open menu stays put
            await ev(`document.querySelectorAll('.desktop-team-row')[0].querySelector('.sidebar-kebab-menu [data-on-click="desktop-team-page"]').click(), true`);
            await waitFor(`!!document.querySelector('#team-page-view')?.getClientRects().length && T.state.selectedTeam === '${TEAMS[0]}'`, at + 'Open team page opens the Team page', 6000);

            // › opens the roster in one click, and an open team keeps its tools; the roster keeps Team page ›
            await ev(`document.querySelectorAll('.desktop-team-row [data-on-click="desktop-team-open"]')[0].click(), true`);
            await waitFor(`!!document.querySelector('#live-session-view')?.getClientRects().length`, at + 'back to the Orchestrator', 6000);
            await moveTo('.desktop-team-row:nth-of-type(3) [data-on-click="desktop-team-open"]');
            await ev(`document.querySelectorAll('.desktop-team-row')[2].querySelector('.desktop-team-fold').click(), true`);
            await waitFor(`!!document.querySelectorAll('.desktop-team-row')[2].querySelector('.desktop-team-agents .session-group-item')`, at + 'one click on › opens the roster', 4000);
            await Input.dispatchMouseEvent({ type: 'mouseMoved', x: 900, y: 600 }); await ev(`document.activeElement?.blur?.(), true`);
            await settled(2, true);
            assert.ok(await ev(`!!document.querySelectorAll('.desktop-team-row')[2].querySelector('.desktop-team-page')`), at + 'the open roster keeps Team page ›');
            await ev(`document.querySelectorAll('.desktop-team-row')[2].querySelector('.desktop-team-fold').click(), true`);
            await ev(framesJs(2));
            await shot(`desktop-teams-rest-1280-${theme}`);

            // phone, 390: team rows have no icons
            at = `390 px ${theme}: `;
            await Emulation.setDeviceMetricsOverride({ width: 390, height: 844, deviceScaleFactor: 1, mobile: true }); await Emulation.setTouchEmulationEnabled({ enabled: true });
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install();
            await setTheme(ev, theme);
            await ev(add);
            await waitFor(`document.querySelectorAll('.phone-team-row').length === 3`, at + 'three team rows', 6000);
            const phone = await ev(`[...document.querySelectorAll('.phone-team-row')].map(r => r.querySelectorAll('button, svg, .material-icons, .sidebar-kebab-btn').length)`);
            assert.deepEqual(phone, [0, 0, 0], at + 'phone team rows have no icons ' + JSON.stringify(phone));
            await shot(`desktop-teams-reveal-390-${theme}`);
        }
    } finally { await client.close(); }
    console.log('PASS desktop Teams rows: no icons at rest; ⋯ and › on the selected, hovered and focused row; Open team page in ⋯; phone rows without icons (1280, 390, dark and light)');
})().catch(e => { console.error(e); process.exit(1); });
