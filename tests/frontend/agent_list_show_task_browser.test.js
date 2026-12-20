// Show task (task #22321, the Operator: "Lets add a show task, that shows the task without the grouping"): Group and filter has Show task under Show summary and Show model. Ticked, each agent row
// with a task shows its task line (#N, the one link, and the title on one line cut with an ellipsis), as the Task box draws it, in any grouping, the Task box's too (task #22337: its rows had the line with the box unticked); on by default; the choice survives a reload; a hover
// does not move the row. Phone follows approved mock v2: full task title wraps without clipping or horizontal overflow; desktop retains single-line ellipsis. At 1280 px (the sidebar's panel) and 390 px (the phone's). Drives Chrome over CDP through agent_view_harness.js.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const { openDesktopTeams } = require('./helpers/desktop_teams_fixture');
const { framesJs, coralReady } = require('./helpers/wait');

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    await Page.addScriptToEvaluateOnNewDocument({ source: require('./helpers/phone_agents_mode').SOURCE }); // This suite exercises individual agent rows.

    const { Input } = client;
    const TITLE = 'Ship the release plan with every last change the Operator asked for in the review';
    const ROWS = [
        { session_id: 't1', name: 'coral-go', display_name: 'Worker', agent_type: 'claude', board_project: 'team-x', working_directory: '/work/coral', repo_name: 'coral', board_task: { id: 412, title: TITLE, status: 'in_progress' } },
        { session_id: 't2', name: 'coral-go', display_name: 'Helper', agent_type: 'claude', board_project: 'team-x', working_directory: '/work/coral', repo_name: 'coral' },
    ];
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        for (const [tag, w, h, mobile, list, header] of [['1280', 1280, 800, false, '#live-sessions-list', '.sidebar-header'], ['390', 390, 844, true, '#mobile-session-list', '.mobile-list-header']]) {
            const rows = async () => { await ev(`(async () => { const feed = ${JSON.stringify(ROWS)}; window.__m.agents = {}; const originalEntry = window.__m.entry.bind(window.__m); window.__m.entry = a => ({ ...originalEntry(a), ...feed.find(s => s.session_id === a.session_id) }); for (const row of feed) window.__m.add(row.name, 'A', 1, { ...row, sleeping: false }); T.state.liveSessions = feed; T.render.renderLiveSessions(T.state.liveSessions); return true; })()`); await openDesktopTeams(ev); await require('./helpers/phone_teams_fixture').openPhoneTeams(ev); if (mobile) await ev(`import((window.__coralStatic || '/static/') + 'mobile.js').then(m => { m.syncMobileAgentList(); return true; })`); await waitFor(`document.querySelectorAll('${list} .session-group-item[data-session-id]').length >= 2`, `${tag}: the rows`, 6000); };
            const B = `(k => document.querySelector('${header} [data-display-input="' + k + '"]'))`; // page side
            const line = () => ev(`(() => { const row = id => document.querySelector('${list} .session-group-item[data-session-id="' + id + '"]'), t = row('t1')?.querySelector('.session-task-line'), link = t?.querySelector('.task-id-link'), cs = t && getComputedStyle(t);
                return { on: !!t, link: link ? link.textContent : '', text: t ? t.textContent : '', one: !!t && cs.whiteSpace === 'nowrap' && cs.textOverflow === 'ellipsis' && t.scrollWidth > t.clientWidth && t.getBoundingClientRect().height < 24, wrap: !!t && cs.whiteSpace === 'normal' && cs.overflowWrap === 'anywhere', unclipped: !!t && t.scrollWidth <= t.clientWidth + 1 && t.scrollHeight <= t.clientHeight + 1, inside: !!t && t.getBoundingClientRect().left >= row('t1').getBoundingClientRect().left && t.getBoundingClientRect().right <= row('t1').getBoundingClientRect().right + 1, overflow: document.documentElement.scrollWidth - innerWidth, other: !!row('t2')?.querySelector('.session-task-line') }; })()`);
            await Emulation.setDeviceMetricsOverride({ width: w, height: h, deviceScaleFactor: 1, mobile }); await Emulation.setTouchEmulationEnabled({ enabled: mobile });
            await Page.navigate({ url: process.env.CORAL_TEST_URL + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev, 'startup', 'liveList', 'settings');
            await ev(`try { localStorage.removeItem('coral-show-task'); localStorage.setItem('coral-group-team', 'true'); localStorage.setItem('coral-group-task', 'false'); } catch (e) {} true`);
            await rows();
            console.log(`${tag}: Show task sits under Show summary and Show model, on for a fresh profile; unticked, no row has a task line, the Task box's neither`);
            const order = await ev(`[...document.querySelector('${header}').querySelectorAll('[data-display-input]')].map(b => b.dataset.displayInput).filter(k => k !== 'server')`);
            assert.deepEqual(order, ['summary', 'model', 'task'], `${tag}: ` + JSON.stringify(order));
            const box = await ev(`(() => { const b = ${B}('task'); return { checked: b.checked, label: b.closest('label').textContent.trim() }; })()`);
            assert.deepEqual(box, { checked: true, label: 'Show task' }, `${tag}: ` + JSON.stringify(box));
            await waitFor(`!!document.querySelector('${list} .session-group-item[data-session-id="t1"] .session-task-line')`, `${tag}: on for a fresh profile, the task line`, 6000);
            await ev(`${B}('task').click(); true`);
            for (const task of [false, true]) {
                await ev(`localStorage.setItem('coral-group-task', '${task}'); true`); await rows(); await ev(framesJs(2));
                assert.equal((await line()).on, false, `${tag}: unticked, no task line (Task box ${task ? 'on' : 'off'})`);
                assert.equal(await ev(`!!document.querySelector('${list} .status-queued')`), false, `${tag}: unticked, no queued tag either`);
            }
            await ev(`localStorage.setItem('coral-group-task', 'false'); true`);
            for (const team of [true, false]) {
                const how = team ? 'grouped by Team' : 'with no grouping';
                await ev(`localStorage.setItem('coral-group-team', '${team}'); true`); await rows();
                if (!(await ev(`${B}('task').checked`))) await ev(`${B}('task').click(); true`);
                await waitFor(`!!document.querySelector('${list} .session-group-item[data-session-id="t1"] .session-task-line')`, `${tag}: the task line ${how}`, 6000);
                const l = await line();
                assert.equal(l.link, '#412', `${tag} ${how}: the #N link ` + JSON.stringify(l));
                assert.equal(l.text, '#412' + TITLE, `${tag} ${how}: #N and the title ` + JSON.stringify(l));
                if (mobile) {
                    assert.ok(l.wrap && l.unclipped && l.inside, `${tag} ${how}: mock-v2 full task title wraps inside its card without clipping ` + JSON.stringify(l));
                    assert.equal(l.overflow, 0, `${tag} ${how}: no horizontal overflow`);
                } else assert.ok(l.one, `${tag} ${how}: one line, cut with an ellipsis ` + JSON.stringify(l));
                assert.equal(l.other, false, `${tag} ${how}: an agent with no task has no line`);
            }
            console.log(`${tag}: a hover does not move the row's lines`);
            const at = () => ev(`(() => { const r = document.querySelector('${list} .session-group-item[data-session-id="t1"]'), t = r.querySelector('.session-task-line').getBoundingClientRect(), n = r.querySelector('.session-label').getBoundingClientRect(), b = r.getBoundingClientRect(); return { h: Math.round(b.height), task: [Math.round(t.left), Math.round(t.top)], name: [Math.round(n.left), Math.round(n.top)], x: Math.round(b.left + b.width / 2), y: Math.round(b.top + 8) }; })()`);
            const rest = await at();
            await Input.dispatchMouseEvent({ type: 'mouseMoved', x: rest.x, y: rest.y }); await ev(framesJs(2));
            const hover = await at();
            assert.deepEqual([hover.h, hover.task, hover.name], [rest.h, rest.task, rest.name], `${tag}: same place on a hover ` + JSON.stringify([rest, hover]));
            await Input.dispatchMouseEvent({ type: 'mouseMoved', x: 1, y: h - 1 });
            console.log(`${tag}: the choice survives a reload`);
            await Page.navigate({ url: process.env.CORAL_TEST_URL + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev, 'startup', 'liveList', 'settings');
            await rows(); await waitFor(`!!document.querySelector('${list} .session-group-item[data-session-id="t1"] .session-task-line')`, `${tag}: the task line after a reload`, 6000);
            assert.equal(await ev(`${B}('task').checked`), true, `${tag}: Show task stays ticked`);
            console.log(`${tag}: off again, no task line`);
            await ev(`${B}('task').click(); true`);
            await waitFor(`!document.querySelector('${list} .session-task-line')`, `${tag}: the task line gone`, 6000);
            await ev(`try { localStorage.removeItem('coral-show-task'); localStorage.removeItem('coral-group-team'); localStorage.removeItem('coral-group-task'); } catch (e) {} true`);
        }
        console.log('PASS');
    } finally { try { await client.close(); } catch (e) {} }
})().catch(e => { console.error(e); process.exit(1); });
