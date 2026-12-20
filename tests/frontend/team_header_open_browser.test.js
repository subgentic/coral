// A team's header opens the team (#5989): clicking the name, or Enter on the focused header, enters the team; the chevron before the name is the one control that
// collapses its group (a button with aria-expanded, a 44 px target on a phone). A folder header still collapses as a whole. Run against an isolated dev server.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const { coralReady } = require('./helpers/wait');

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    await Page.addScriptToEvaluateOnNewDocument({ source: require('./helpers/phone_agents_mode').SOURCE }); // This suite exercises individual agent rows.

    try {
        await Page.enable();
        await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        for (const [dev, w, h, mobile] of [['desktop', 1280, 800, false], ['phone', 390, 844, true]]) {
            console.log(dev);
            await Emulation.setDeviceMetricsOverride({ width: w, height: h, deviceScaleFactor: 1, mobile });
            await Emulation.setTouchEmulationEnabled({ enabled: mobile });
            await Page.navigate({ url: process.env.CORAL_TEST_URL + '/' }); await Page.loadEventFired(); await install();
            await coralReady(ev);
            const root = dev === 'phone' ? '#mobile-session-list' : '#live-sessions-list';
            await ev(`(() => { localStorage.removeItem('coral_collapsed_groups'); window.__m.agents = {};
                for (let a = 1; a <= 2; a++) window.__m.add('ta' + a, 'A', 1, { sleeping: false, session_id: 'sid-' + a, board_project: 'team-one' });
                window.__LIVE = Object.values(window.__m.agents).map(x => window.__m.entry(x)); T.state.liveSessions = window.__LIVE; T.render.renderLiveSessions(window.__LIVE);
                if (${dev === 'phone'}) window.syncMobileAgentList && window.syncMobileAgentList();
                window.__entered = []; window.openTeamPage = (b) => { window.__entered.push(b); return true; }; return true; })()`);
            { // Both widths now use the same Teams controls.
                // Desktop Teams (#27886 / #27667): name button opens the team's lead without folding; Open team page button opens the team page; chevron alone expands/collapses.
                await waitFor(`!!document.querySelector('${root} .desktop-team-fold[data-team="team-one"]')`, 'desktop team row');
                await ev(`window.__selected = []; window.selectLiveSession = (n, t, id) => { window.__selected.push(id || n); return true; }; true`);
                const chev = `document.querySelector('${root} .desktop-team-fold[data-team="team-one"]')`;
                const nameBtn = `document.querySelector('${root} .desktop-team-toggle[data-team="team-one"]')`;
                const pageBtn = `document.querySelector('${root} .desktop-team-open-page[data-team="team-one"]')`;
                const b = await ev(`(() => { const c = ${chev}, n = ${nameBtn}, p = ${pageBtn}; return { tag: c.tagName, expanded: c.getAttribute('aria-expanded'), label: c.getAttribute('aria-label'), nameLabel: n.getAttribute('aria-label'), pageLabel: p.getAttribute('aria-label') }; })()`);
                assert.deepEqual([b.tag, b.expanded, b.label, b.pageLabel], ['BUTTON', 'false', 'Expand team-one', 'Open team-one team page'], dev + ': ' + JSON.stringify(b));
                assert.match(b.nameLabel, /^Open team-one/, dev + ': name button aria-label ' + JSON.stringify(b));

                await ev(`${nameBtn}.click(); true`);
                assert.deepEqual(await ev(`window.__selected`), ['sid-1'], dev + ': clicking the name opens the team lead');
                assert.equal(await ev(`${chev}.getAttribute('aria-expanded')`), 'false', dev + ': and does not expand/collapse it');

                await ev(`${chev}.click(); true`);
                await waitFor(`${chev}.getAttribute('aria-expanded') === 'true'`, 'the chevron expands the team');
                assert.deepEqual(await ev(`window.__selected`), ['sid-1'], dev + ': the chevron does not open the team');
                assert.equal(await ev(`${chev}.getAttribute('aria-label')`), 'Collapse team-one');
                assert.equal(await ev(`document.querySelectorAll('${root} .desktop-team-agents .session-group-item').length`), 2, dev + ': expanding reveals both agents');

                await ev(`${pageBtn}.click(); true`);
                await waitFor(`T.state.selectedTeam === 'team-one'`, 'Open team page button opens team page');
                assert.equal(await ev(`T.state.selectedTeam`), 'team-one', dev + ': Open team page button enters team-one');
                assert.equal(await ev(`${chev}.getAttribute('aria-expanded')`), 'true', dev + ': Open team page does not collapse the group');
                await ev(`window.exitTeamPage?.({ force: true }); window.__coral._goHome(); true`);

                await ev(`${chev}.click(); true`);
                await waitFor(`${chev}.getAttribute('aria-expanded') === 'false'`, 'the chevron collapses it again');
                if (mobile) {
                    const size=await ev(`(() => {const r=${chev}.getBoundingClientRect();return {w:r.width,h:r.height};})()`);
                    assert.ok(size.w>=44&&size.h>=44,dev+': 44 px chevron '+JSON.stringify(size));
                    await ev(`${nameBtn}.focus();true`);
                    await client.Input.dispatchKeyEvent({type:'keyDown',key:'Enter',code:'Enter',windowsVirtualKeyCode:13,text:'\r'});
                    await client.Input.dispatchKeyEvent({type:'keyUp',key:'Enter',code:'Enter',windowsVirtualKeyCode:13});
                    assert.deepEqual(await ev(`window.__selected`),['sid-1','sid-1'],dev+': Enter on the team name opens the lead');
                }
            }
        }
        console.log('PASS team header: the name opens the team, the chevron collapses, Enter opens');
    } finally { await client.close(); }
})().catch(e => { console.error(e); process.exitCode = 1; });
