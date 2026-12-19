// #26533: Teams uses the Agents view's folder groups for solo agents, never a separate No team card.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const { coralReady, framesJs } = require('./helpers/wait');
const { TOUCH_AREA } = require('./helpers/touch_area');
const BASE = require('./test_base').BASE;
(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const shot = require('./helpers/browser_shot')(Page);
    try {
        await Page.enable();
        await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD + `\nlocalStorage.setItem('coral-desktop-agent-view', 'teams'); localStorage.setItem('coral-group-team', 'true'); localStorage.removeItem('coral-status-folded');` });
        await Emulation.setDeviceMetricsOverride({ width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
        await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev);
        await ev(`(async () => {
            await import((window.__coralStatic || '/static/') + 'status_groups.js');
            window.__m.agents = {};
            const entry = window.__m.entry; window.__m.entry = a => ({ ...entry.call(window.__m, a), model: 'claude-sonnet-5-5', name: a.board_project ? a.name : a.name === 'Agent 3' ? 'notes' : 'coral', working_directory: a.name === 'Agent 3' ? '/work/notes' : '/work/coral' });
            for (const [name, fields] of [['Orchestrator', { board_project: 'Atlas', board_is_orchestrator: true }], ['Agent 1', { working_directory: '/work/coral' }], ['Agent 2', { working_directory: '/work/coral' }], ['Agent 3', { working_directory: '/work/notes' }]]) window.__m.add(name, name[0], 3, { sleeping: false, display_name: name, ...fields });
            T.state.liveSessions = Object.values(window.__m.agents).map(a => ({ ...window.__m.entry(a), model: 'claude-sonnet-5-5' }));
            T.render.renderLiveSessions(T.state.liveSessions);
            document.querySelector('#live-sessions-list').closest('.sidebar-section').classList.remove('collapsed'); return true;
        })()`);
        await waitFor(`document.querySelectorAll('.desktop-team-row').length === 1`, 'Teams renders its team', 5000);
        await ev(framesJs(4));
        await shot('solo-1280');
        const folders = `(() => { const list = document.getElementById('live-sessions-list'); return [...list.children].filter(e => e.matches('.session-group-header, .session-group-item, .sleeping-summary-row')).map(e => e.outerHTML.replace(/ tabindex="[^"]*"/g, '').replace(/<span class="group-chevron[^"]*" aria-hidden="true">.*?<\\/span>/g, '')); })()`; // the one difference: a Teams folder row's chevron is at its end, the Agents view's first (the Operator, task #26838)
        assert.equal(await ev(`document.querySelectorAll('#live-sessions-list > .session-group-header').length`), 2, 'solo agents have the two regular folder headers');
        assert.equal(await ev(`!!document.querySelector('.desktop-solo-row, .desktop-worker') || document.getElementById('live-sessions-list').textContent.includes('No team')`), false, 'no separate solo box or No team label');
        const teamsFolders = await ev(folders);
        assert.equal(await ev(`document.querySelectorAll('#live-sessions-list > .session-group-item').length`), 3, 'all solo agents are regular rows');
        const order = await ev(`[...document.getElementById('live-sessions-list').children].map(e => e.classList.contains('desktop-team-row') ? 'team' : e.classList.contains('session-group-header') ? 'folder' : 'other')`);
        assert.ok(order.indexOf('team') < order.indexOf('folder'), 'Teams stays before folders in DOM and keyboard order');
        const area = await ev(`(() => { const h = document.querySelector('#live-sessions-list > .session-group-header'); return (${TOUCH_AREA})(h); })()`);
        assert.ok(area.h >= 43.5, 'folder header keeps its 44 px target');
        await ev(`localStorage.setItem('coral-desktop-agent-view', 'agents'); T.render.renderLiveSessions(T.state.liveSessions); true`);
        await waitFor(`!!document.querySelector('.desktop-team-row')`, 'saved Agents preference still shows Teams', 5000);
        assert.deepEqual(await ev(folders), teamsFolders, 'an old Agents preference preserves Projects folder markup, counts and agent/model lines');
        await ev(`localStorage.setItem('coral-desktop-agent-view', 'teams'); T.render.renderLiveSessions(T.state.liveSessions); true`);
        await waitFor(`!!document.querySelector('.desktop-team-row')`, 'Teams view again', 5000);
        await ev(`window.__soloGroup = document.querySelector('#live-sessions-list > .session-group-header').dataset.group; document.querySelector('#live-sessions-list > .session-group-header').focus(); true`);
        await client.Input.dispatchKeyEvent({ type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
        await client.Input.dispatchKeyEvent({ type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
        await waitFor(`document.querySelector('#live-sessions-list > .session-group-header').getAttribute('aria-expanded') === 'false'`, 'the regular folder fold closes', 5000);
        assert.equal(await ev(`[...document.querySelectorAll('#live-sessions-list > .session-group-item')].filter(e => e.dataset.group === window.__soloGroup).length`), 0, 'closed folder has no agent rows');
        await ev(`document.querySelector('#live-sessions-list > .session-group-header').click(); true`);
        await waitFor(`document.querySelectorAll('#live-sessions-list > .session-group-item').length === 3`, 'the folder reopens its agents', 5000);
        await ev(framesJs(2)); await shot('solo-reopened-1280');
        console.log('desktop_teams_solo_browser: ok');
    } finally { await client.close(); }
})().catch(e => { console.error(e); process.exitCode = 1; });
