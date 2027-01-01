// #30713: Hovering or focusing the sidebar 'queued' pill renders an unclipped fixed tooltip
// explaining what the agent is queued on (waiting_resource, blocked_by, start_after, parked,
// queued_count, legacy fallback, XSS safety) without colliding with .session-tooltip.
// Drives real Chrome over CDP at 1280px desktop and 390px phone via agent_view_harness.js.
'use strict';
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const { openDesktopTeams } = require('./helpers/desktop_teams_fixture');
const { openPhoneTeams } = require('./helpers/phone_teams_fixture');
const { framesJs } = require('./helpers/wait');

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const { Input } = client;
    const row = (id, name, boardTask) => ({
        session_id: id,
        name: 'coral-' + id,
        display_name: name,
        agent_type: 'claude',
        board_project: 'coral-go-team',
        working_directory: '/work/coral',
        repo_name: 'coral',
        working: false,
        waiting_for_input: false,
        board_task: boardTask,
    });
    const XSS = '<img src=x onerror=alert(1)>';
    const ROWS = [
        row('q-res', 'Frontend Dev 8', {
            id: 30713,
            title: 'Queued pill tooltip',
            status: 'pending',
            waiting_resource: 'mini',
            queued_count: 3,
        }),
        row('q-block', 'Backend Dev 2', {
            id: 30712,
            title: `Ship API ${XSS}`,
            status: 'pending',
            blocked_by: [
                { id: 30701, title: 'Schema migration' },
                { id: 30702, title: `Verify ${XSS}` },
            ],
        }),
        row('q-sched', 'QA Engineer', {
            id: 30715,
            title: 'Scheduled sweep',
            status: 'pending',
            start_after: '2027-01-02T15:30:00Z',
            parked: true,
        }),
        row('q-legacy', 'Docs Dev', {
            id: 30716,
            title: 'Legacy queued task',
            status: 'pending',
        }),
    ];

    try {
        await Page.enable();
        await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });

        // 1. Desktop 1280px: hover over .status-queued, unclipped popover, .session-tooltip suppressed, keyboard focus/Escape, XSS safety.
        await Emulation.setDeviceMetricsOverride({ width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
        await Emulation.setTouchEmulationEnabled({ enabled: false });
        await Page.navigate({ url: process.env.CORAL_TEST_URL + '/' });
        await Page.loadEventFired();
        await install();
        await ev(`try { localStorage.removeItem('coral-show-task'); localStorage.setItem('coral-group-team', 'true'); localStorage.setItem('coral-group-task', 'true'); } catch (e) {} true`);
        await ev(`(() => { T.state.liveSessions = ${JSON.stringify(ROWS)}; T.render.renderLiveSessions(T.state.liveSessions); return true; })()`);
        await openDesktopTeams(ev);
        await waitFor(`!!document.querySelector('#live-sessions-list .session-group-item[data-session-id="q-res"] .status-queued')`, 'desktop queued pill renders', 8000);
        await ev(framesJs(3));

        // Hover over q-res pill using real CDP mouse movement
        const resPt = await ev(`(() => { const p = document.querySelector('#live-sessions-list .session-group-item[data-session-id="q-res"] .session-name-row > .status-queued'); const r = p.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2, text: p.textContent }; })()`);
        assert.equal(resPt.text, 'queued', 'desktop pill text stays queued');
        await Input.dispatchMouseEvent({ type: 'mouseMoved', x: resPt.x, y: resPt.y });
        await waitFor(`!!document.getElementById('queued-reason-tooltip')`, 'desktop hover opens queued tooltip', 4000);
        await ev(framesJs(2));

        const resTip = await ev(`(() => {
            const tip = document.getElementById('queued-reason-tooltip');
            const row = document.querySelector('#live-sessions-list .session-group-item[data-session-id="q-res"]');
            const st = row.querySelector(':scope > .session-tooltip');
            const r = tip.getBoundingClientRect();
            const sidebar = document.querySelector('.sidebar')?.getBoundingClientRect();
            return {
                text: tip.textContent,
                parentTag: tip.parentElement.tagName,
                position: getComputedStyle(tip).position,
                left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height,
                vw: window.innerWidth, vh: window.innerHeight,
                sidebarRight: sidebar ? sidebar.right : 0,
                rowSuppressed: row.classList.contains('queued-tip-open'),
                sessionTipDisplay: st ? getComputedStyle(st).display : 'none',
            };
        })()`);
        assert.equal(resTip.parentTag, 'BODY', 'tooltip mounts on document.body to avoid sidebar overflow clipping');
        assert.equal(resTip.position, 'fixed', 'tooltip is fixed positioned');
        assert.ok(resTip.width > 80 && resTip.height > 20, `tooltip has real painted box: ${JSON.stringify(resTip)}`);
        assert.ok(resTip.left >= 0 && resTip.top >= 0 && resTip.right <= resTip.vw && resTip.bottom <= resTip.vh, `tooltip stays inside viewport: ${JSON.stringify(resTip)}`);
        assert.equal(resTip.rowSuppressed, true, 'row marks .queued-tip-open');
        assert.equal(resTip.sessionTipDisplay, 'none', '.session-tooltip is hidden while queued tooltip is open');
        assert.ok(resTip.text.includes('Queued on resource: mini'), `shows resource: ${resTip.text}`);
        assert.ok(resTip.text.includes('Task #30713: Queued pill tooltip'), `shows task: ${resTip.text}`);
        assert.ok(resTip.text.includes('+2 more queued'), `shows queued_count: ${resTip.text}`);

        // Move to q-block pill: verify blocked_by + XSS safety
        const blkPt = await ev(`(() => { const p = document.querySelector('#live-sessions-list .session-group-item[data-session-id="q-block"] .session-name-row > .status-queued'); const r = p.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
        await Input.dispatchMouseEvent({ type: 'mouseMoved', x: blkPt.x, y: blkPt.y });
        await waitFor(`document.getElementById('queued-reason-tooltip')?.textContent.includes('Blocked by #30701')`, 'blocked_by tooltip updates', 4000);
        const blkTip = await ev(`(() => {
            const tip = document.getElementById('queued-reason-tooltip');
            return { text: tip.textContent, injected: tip.querySelectorAll('img, script').length, rowInjected: document.querySelector('#live-sessions-list .session-group-item[data-session-id="q-block"]').querySelectorAll('img, script').length };
        })()`);
        assert.equal(blkTip.injected, 0, 'zero injected DOM nodes in tooltip');
        assert.equal(blkTip.rowInjected, 0, 'zero injected DOM nodes in row');
        assert.ok(blkTip.text.includes('Blocked by #30701 Schema migration'), `shows blocker 1: ${blkTip.text}`);
        assert.ok(blkTip.text.includes(`Blocked by #30702 Verify ${XSS}`), `renders XSS payload as literal text: ${blkTip.text}`);

        // Move pointer away -> closes tooltip
        await Input.dispatchMouseEvent({ type: 'mouseMoved', x: 600, y: 400 });
        await waitFor(`!document.getElementById('queued-reason-tooltip')`, 'moving pointer away closes tooltip', 4000);

        // Keyboard focus on q-sched pill -> opens scheduled + parked tooltip, Escape closes
        await ev(`(() => { const p = document.querySelector('#live-sessions-list .session-group-item[data-session-id="q-sched"] .session-name-row > .status-queued'); p.focus(); return true; })()`);
        await waitFor(`!!document.getElementById('queued-reason-tooltip')`, 'keyboard focus opens tooltip', 4000);
        const schedText = await ev(`document.getElementById('queued-reason-tooltip').textContent`);
        assert.match(schedText, /Scheduled for .+/i, `shows scheduled time: ${schedText}`);
        assert.ok(schedText.includes('Parked in backlog (--later)'), `shows parked status: ${schedText}`);
        await Input.dispatchKeyEvent({ type: 'keyDown', key: 'Escape', code: 'Escape' });
        await Input.dispatchKeyEvent({ type: 'keyUp', key: 'Escape', code: 'Escape' });
        await waitFor(`!document.getElementById('queued-reason-tooltip')`, 'Escape dismisses tooltip', 4000);

        // Legacy fallback on q-legacy pill via focus
        await ev(`(() => { const p = document.querySelector('#live-sessions-list .session-group-item[data-session-id="q-legacy"] .session-name-row > .status-queued'); p.focus(); return true; })()`);
        await waitFor(`document.getElementById('queued-reason-tooltip')?.textContent.includes('Task #30716')`, 'legacy fallback opens', 4000);
        const legacyText = await ev(`document.getElementById('queued-reason-tooltip').textContent`);
        assert.match(legacyText, /waiting to be claimed/i, `legacy fallback explains waiting: ${legacyText}`);
        await Input.dispatchKeyEvent({ type: 'keyDown', key: 'Escape', code: 'Escape' });
        await Input.dispatchKeyEvent({ type: 'keyUp', key: 'Escape', code: 'Escape' });

        // 2. Phone 390px: verify .task-line-queued carries tooltip and stays clamped inside 390px viewport.
        await Emulation.setDeviceMetricsOverride({ width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
        await Emulation.setTouchEmulationEnabled({ enabled: true });
        await Page.navigate({ url: process.env.CORAL_TEST_URL + '/' });
        await Page.loadEventFired();
        await install();
        await ev(`try { localStorage.removeItem('coral-show-task'); localStorage.setItem('coral-group-team', 'true'); localStorage.setItem('coral-group-task', 'true'); } catch (e) {} true`);
        await ev(`(() => { T.state.liveSessions = ${JSON.stringify(ROWS)}; T.render.renderLiveSessions(T.state.liveSessions); return true; })()`);
        await openPhoneTeams(ev);
        await waitFor(`!!document.querySelector('#mobile-session-list .session-group-item[data-session-id="q-res"] .task-line-queued')`, 'phone task-line-queued renders', 8000);
        await ev(framesJs(3));

        const phoneCheck = await ev(`(() => {
            const p = document.querySelector('#mobile-session-list .session-group-item[data-session-id="q-res"] .task-line-queued');
            p.focus();
            const tip = document.getElementById('queued-reason-tooltip');
            const r = tip ? tip.getBoundingClientRect() : null;
            return {
                text: p.textContent,
                aria: p.getAttribute('aria-label'),
                tipText: tip ? tip.textContent : '',
                inViewport: !!r && r.left >= 0 && r.right <= window.innerWidth && r.top >= 0 && r.bottom <= window.innerHeight,
            };
        })()`);
        assert.equal(phoneCheck.text, 'queued', 'phone task-line pill text stays queued');
        assert.ok(phoneCheck.aria?.includes('Queued on resource: mini'), `phone aria-label carries reason: ${phoneCheck.aria}`);
        assert.ok(phoneCheck.tipText.includes('Queued on resource: mini'), `phone tooltip renders reason: ${phoneCheck.tipText}`);
        assert.equal(phoneCheck.inViewport, true, `phone tooltip stays inside 390px viewport: ${JSON.stringify(phoneCheck)}`);

        console.log('queued_pill_tooltip_browser: ok');
    } finally {
        try { client.close(); } catch {}
    }
})().catch(e => { console.error(e); process.exit(1); });
