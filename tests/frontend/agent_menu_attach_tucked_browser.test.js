// The agent menu keeps Attach out of the first click's way (#17492, walk 71 L15: a click aimed at the first item toasted "Terminal opened"). Attach opens a real Terminal window on the computer, so it sits
// under More, where no click can land until More is opened; and the first item (Sleep, since Stop archives, #19674) stays under the pointer while the menu opens and the live list redraws. Real mouse events, 1280 and 390 px, the page's mocked agents.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;
const { coralReady, framesJs } = require('./helpers/wait');

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const { Input } = client;
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD }); await Page.addScriptToEvaluateOnNewDocument({ source: require('./helpers/phone_agents_mode').SOURCE }); await Emulation.setFocusEmulationEnabled({ enabled: true });
        for (const [w, h, mobile] of [[1280, 800, false], [390, 844, true]]) {
            await Emulation.setDeviceMetricsOverride({ width: w, height: h, deviceScaleFactor: 1, mobile }); await Emulation.setTouchEmulationEnabled({ enabled: mobile });
            await Page.navigate({ url: BASE + '/agents' }); await Page.loadEventFired(); await install();
            await coralReady(ev, 'startup', 'liveList', 'liveListLoaded', 'settings');
            const setList = () => ev(`window.__m.add('proj1', 'A', 2, { sleeping: false, session_id: 'w-sid', display_name: 'Writer', board_project: 'team-x' }); window._coralSetLiveSessions(Object.values(window.__m.agents).map(a => window.__m.entry(a))); true`);
            await ev(`import((window.__coralStatic || '/static/') + 'menu_help.js').then(() => true)`); // the help lines module is in, as it is a moment after the page loads
            await setList(); await require('./helpers/phone_teams_fixture').openPhoneTeams(ev);
            if (!mobile) { // Desktop defaults to Teams (#27886): open team-x so its agent row is visible.
                await waitFor(`!!document.querySelector('#live-sessions-list .desktop-team-fold[data-team="team-x"]')`, 'the desktop team row', 10000);
                await ev(`(() => { const f = document.querySelector('#live-sessions-list .desktop-team-fold[data-team="team-x"][aria-expanded="false"]'); if (f) f.click(); document.activeElement?.blur(); return true; })()`);
            }
            await waitFor(`!!document.querySelector('.session-group-item .sidebar-kebab-btn')`, 'the agent row', 10000);
            await ev(framesJs(40)); // rc4's sidebar finishes its first builds and redraws a moment after the row appears: the click comes after, as a person's would
            const click = async p => { await Input.dispatchMouseEvent({ type: 'mouseMoved', x: p.x, y: p.y }); await Input.dispatchMouseEvent({ type: 'mousePressed', x: p.x, y: p.y, button: 'left', clickCount: 1 }); await Input.dispatchMouseEvent({ type: 'mouseReleased', x: p.x, y: p.y, button: 'left', clickCount: 1 }); };
            const rowAt = await ev(`(() => { const r = document.querySelector('.session-group-item').getBoundingClientRect(); return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) }; })()`); await Input.dispatchMouseEvent({ type: 'mouseMoved', x: rowAt.x, y: rowAt.y }); await ev(framesJs(4)); // the row's ... shows on hover at 1280 (mock v2, task #22105), so a person hovers the row first
            const kebab = await ev(`(() => { const r = document.querySelector('.session-group-item .sidebar-kebab-btn').getBoundingClientRect(); return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) }; })()`);
            await click(kebab);
            await waitFor(`[...document.querySelectorAll('.sidebar-kebab-menu')].some(m => getComputedStyle(m).display !== 'none' && getComputedStyle(m).visibility !== 'hidden')`, `${w} px: the menu opens`, 4000);
            const probe = () => ev(`(() => { const m = [...document.querySelectorAll('.sidebar-kebab-menu')].find(x => getComputedStyle(x).display !== 'none'); const items = [...m.querySelectorAll('.overflow-menu-item, .menu-item')];
                const arch = items.find(e => /^Sleep/.test(e.textContent.trim())); const att = items.find(e => /^Attach$/.test(e.textContent.trim()));
                const r = arch && arch.getBoundingClientRect(); const at = r && document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
                return { archive: !!arch, x: r && Math.round(r.left + r.width / 2), y: r && Math.round(r.top + r.height / 2), hit: !!(at && arch.contains(at)), attachClickable: !!(att && att.getClientRects().length > 0) }; })()`);
            const first = await probe(); await ev(framesJs(23)); // the menu has settled (menu_help adds its lines a tick after the click)
            const settled = await probe();
            assert.ok(first.archive, `${w} px: the menu has Sleep`);
            assert.deepEqual([settled.x, settled.y], [first.x, first.y], `${w} px: Sleep does not move under the pointer while the menu opens`);
            assert.ok(first.hit, `${w} px: Sleep is what is under its own centre`);
            assert.equal(first.attachClickable, false, `${w} px: Attach cannot be clicked until More is opened`);
            await ev(framesJs(6));
            await setList(); await require('./helpers/phone_teams_fixture').openPhoneTeams(ev);
            await ev(framesJs(6));
            const later = await probe(); 
            assert.deepEqual([later.x, later.y, later.hit, later.attachClickable], [first.x, first.y, true, false], `${w} px: Sleep stays where it was and Attach stays tucked after the list redraws with the same agents`);
            await ev(`(() => { const m = [...document.querySelectorAll('.sidebar-kebab-menu')].find(x => getComputedStyle(x).display !== 'none'); [...m.querySelectorAll('[data-on-click="team-menu-more"]')][0].click(); return true; })()`);
            await ev(framesJs(3));
            assert.equal((await probe()).attachClickable, true, `${w} px: More shows Attach`);
        }
    } finally { await client.close(); }
    console.log('agent_menu_attach_tucked_browser: ok');
})().catch(e => { console.error(e); process.exit(1); });
