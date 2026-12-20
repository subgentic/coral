// A sleeping agent is a normal row (#10062, the desktop tester: after a restart the asleep Orchestrator was an italic "1 sleeping agent" line, not an agent): up to three asleep in a team stay rows, after the awake ones, with
// the Asleep mark (a Sleeping chip until #22105), and Wake in More (the approved Calm Tree A1 mock, #27723). Four or more in one team fold into "N sleeping agents" as
// before, so a team of nineteen asleep is not a wall of rows. 1280 px, a desktop sidebar.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { connect } = require('./agent_view_harness');
const { coralReady } = require('./helpers/wait');

const uid = n => '0000' + String(n).padStart(4, '0') + '-0000-4000-8000-000000000000';
const row = (n, o) => Object.assign({ name: 'ag-' + n, session_id: uid(n), agent_type: 'claude', server: 'local', status: 'idle', summary: '', display_name: 'Agent ' + n, working_directory: '/repo/t', branch: '', board_project: 'beta-team', staleness_seconds: 100, working: false, waiting_for_input: false, sleeping: false }, o);

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const found = [];
    const check = (ok, msg) => { if (!ok) found.push(msg); };
    const shot = require('./helpers/browser_shot')(Page);
    const show = async sessions => { await ev(`(async () => { T.state.liveSessions = ${JSON.stringify(sessions)}; T.render.renderLiveSessions(T.state.liveSessions); window.syncMobileAgentList?.(); return true; })()`);
        await ev(require('./helpers/wait').framesJs(2)); };
    const list = (root = '#live-sessions-list') => ev(`(() => ({ order: [...document.querySelectorAll('${root} .session-group-item')].map(li => ({ name: li.querySelector('.session-label-name')?.textContent.trim(), asleep: li.classList.contains('sleeping'), chip: [...li.querySelectorAll('.chip')].map(c => c.textContent.trim()), mark: li.querySelector('.session-dot')?.getAttribute('aria-label'), wake: (() => { const b = li.querySelector('.session-name-row > .btn[data-mode="wake"]'); return b ? { name: b.getAttribute('aria-label'), display: getComputedStyle(b).display } : null; })() })), summary: [...document.querySelectorAll('${root} .sleeping-summary-row')].map(e => e.textContent.replace(/\\s+/g, ' ').trim()) }))()`);
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: require('./helpers/phone_agents_mode').SOURCE }); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        await Emulation.setDeviceMetricsOverride({ width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
        await Page.navigate({ url: process.env.CORAL_TEST_URL + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev);

        console.log('1. Desktop Teams: plain sleepers fold behind Sleeping N; expanding reveals rows with Asleep mark and Wake in More');
        await show([row(1, { sleeping: true }), row(2), row(3, { sleeping: true })]);
        await ev(`(() => { const b = document.querySelector('#live-sessions-list .desktop-team-fold'); if (b && b.getAttribute('aria-expanded') !== 'true') b.click(); return true; })()`);
        await waitFor(`!!document.querySelector('#live-sessions-list .sleeping-summary-row button')`, 'desktop Teams Sleeping 2 toggle');
        let l = await list();
        check(l.summary.length === 1 && l.summary[0] === 'Sleeping 2', 'desktop Teams folds 2 plain sleepers into Sleeping 2: ' + JSON.stringify(l.summary));
        check(l.order.filter(x => x.asleep).length === 0, 'no asleep row drawn in desktop Teams until Sleeping 2 is expanded: ' + JSON.stringify(l.order));
        await ev(`document.querySelector('#live-sessions-list .sleeping-summary-row button').click(); true`);
        await waitFor(`document.querySelectorAll('#live-sessions-list .session-group-item.sleeping').length === 2`, 'expanded sleeping rows in desktop Teams');
        l = await list();
        check(l.order.map(x => x.name).join() === 'Agent 2,Agent 1,Agent 3', 'expanded desktop Teams shows awake first, then sleeping rows in order: ' + JSON.stringify(l.order.map(x => x.name)));
        const asleepTeam = l.order.filter(x => x.asleep);
        check(asleepTeam.length === 2 && asleepTeam.every(x => x.chip.join() === '' && x.mark === 'Asleep'), 'each asleep row has the Asleep mark and no chip (#22105): ' + JSON.stringify(asleepTeam));
        check(asleepTeam.every(x => x.wake && /^Wake Agent \d/.test(x.wake.name) && x.wake.display === 'none'), 'and a hidden inline Wake button named for the agent: ' + JSON.stringify(asleepTeam.map(x => x.wake)));
        check(l.order.filter(x => !x.asleep).every(x => x.wake === null), 'an awake agent has no Wake button');
        await ev(`window.__woke = []; window.toggleAgentSleep = (...a) => { window.__woke.push(a.slice(0, 4)); return Promise.resolve(); }; true`);
        await ev(`document.querySelector('#live-sessions-list .session-group-item.sleeping').focus(); true`); await new Promise(r => setTimeout(r, 100)); // sleep-ok: focus-within applies
        const focused = await ev(`(() => { const li = document.querySelector('#live-sessions-list .session-group-item.sleeping'); const w = li.querySelector('.session-name-row > .btn[data-mode="wake"]'); return [getComputedStyle(w).display]; })()`);
        check(focused[0] === 'none', 'Wake stays in More on a focused row: ' + JSON.stringify(focused));
        await shot('sleeping-rows-two');
        await ev(`document.querySelector('#live-sessions-list .session-group-item.sleeping .sidebar-kebab-btn').focus(); true`); await client.Input.dispatchKeyEvent({type:'keyDown',key:'Enter',code:'Enter',text:'\r',windowsVirtualKeyCode:13}); await client.Input.dispatchKeyEvent({type:'keyUp',key:'Enter',code:'Enter',windowsVirtualKeyCode:13}); await waitFor(`document.getElementById(document.querySelector('#live-sessions-list .session-group-item.sleeping .sidebar-kebab-btn').getAttribute('aria-controls'))?.querySelector('[data-mode="wake"]')?.checkVisibility({visibilityProperty:true})`, 'Wake in More'); await ev(`document.getElementById(document.querySelector('#live-sessions-list .session-group-item.sleeping .sidebar-kebab-btn').getAttribute('aria-controls'))?.querySelector('[data-mode="wake"]').focus(); true`); await client.Input.dispatchKeyEvent({type:'keyDown',key:'Enter',code:'Enter',text:'\r',windowsVirtualKeyCode:13}); await client.Input.dispatchKeyEvent({type:'keyUp',key:'Enter',code:'Enter',windowsVirtualKeyCode:13}); await new Promise(r => setTimeout(r, 200)); // sleep-ok: the click's handlers run
        const woke = await ev(`window.__woke`);
        check(woke.length === 1 && woke[0][3] === 'wake', 'Wake wakes that agent: ' + JSON.stringify(woke));
        await ev(`localStorage.removeItem('coral-sleeping-expanded:beta-team'); true`);

        console.log('2. Desktop Projects folder: up to three asleep stay rows, five fold into "5 sleeping agents"');
        const soloRow = (n, o) => row(n, { name: 'proj-sleep', board_project: '', ...o });
        await show([soloRow(1, { sleeping: true }), soloRow(2), soloRow(3, { sleeping: true })]);
        l = await list();
        check(l.summary.length === 0, 'desktop folder: no folded "sleeping agents" line for two: ' + JSON.stringify(l.summary));
        check(l.order.map(x => x.name).join() === 'Agent 2,Agent 1,Agent 3', 'desktop folder: awake first, then two sleeping rows: ' + JSON.stringify(l.order.map(x => x.name)));
        await show([soloRow(1), soloRow(2, { sleeping: true }), soloRow(3, { sleeping: true }), soloRow(4, { sleeping: true }), soloRow(5, { sleeping: true }), soloRow(6, { sleeping: true })]);
        l = await list();
        check(l.summary.length === 1 && /5 sleeping agents/.test(l.summary[0]), 'desktop folder: five asleep are one line, "5 sleeping agents": ' + JSON.stringify(l.summary));
        check(l.order.filter(x => x.asleep).length === 0, 'desktop folder: no asleep row drawn until opened: ' + JSON.stringify(l.order.map(x => x.name)));

        console.log('3. Phone Teams: two and five sleepers use their counted disclosure');
        await Emulation.setDeviceMetricsOverride({ width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
        await Emulation.setTouchEmulationEnabled({ enabled: true });
        await Page.navigate({url:process.env.CORAL_TEST_URL+'/'});await Page.loadEventFired();await install();await coralReady(ev);
        await show([row(1, { sleeping: true }), row(2), row(3, { sleeping: true })]);
        await waitFor(`!!document.querySelector('#mobile-session-list .desktop-team-fold')`, 'phone team fold');
        await ev(`document.querySelector('#mobile-session-list .desktop-team-fold').click();true`);
        l = await list('#mobile-session-list');
        check(l.summary.length === 1 && l.summary[0] === 'Sleeping 2', 'phone: two sleepers retain their counted disclosure: '+JSON.stringify(l.summary));
        check(l.order.filter(x=>x.asleep).length === 0, 'phone: sleepers are hidden until expanded');
        await ev(`document.querySelector('#mobile-session-list .sleeping-summary-row button').click();true`);
        l = await list('#mobile-session-list');
        check(l.order.map(x => x.name).join() === 'Agent 2,Agent 1,Agent 3', 'phone: awake first, then two sleeping rows: ' + JSON.stringify(l.order.map(x => x.name)));
        await ev(`document.querySelector('#mobile-session-list .sleeping-summary-row button').click();true`);
        await show([row(1), row(2, { sleeping: true }), row(3, { sleeping: true }), row(4, { sleeping: true }), row(5, { sleeping: true }), row(6, { sleeping: true })]);
        l = await list('#mobile-session-list');
        check(l.summary.length === 1 && /^Sleeping 5$/.test(l.summary[0]), 'phone: five asleep are one line, "5 sleeping agents": ' + JSON.stringify(l.summary));
        check(l.order.filter(x => x.asleep).length === 0, 'phone: no asleep row drawn until opened: ' + JSON.stringify(l.order.map(x => x.name)));
        assert.equal(found.length, 0, '\n' + found.join('\n'));
        console.log('PASS desktop Teams asleepFold, desktop Projects folder and phone 1-3 vs 4+ sleeping rows');
    } finally { await client.close(); }
})().catch(e => { console.error(e.message); process.exitCode = 1; });
