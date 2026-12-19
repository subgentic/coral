// Task #24436 (the Operator on v2.1.29: "sleeping agents are still shifting down on hover"): under the mouse a sidebar row shows its ⋯ (Wake and Sleep live in More, #27723) in
// place of the time; the row's own layout must not move. Task #24015 (agent_row_lines_overlap_browser) checks that no two lines overlap; this suite checks that
// nothing moves: for a sleeping row in the "N sleeping agents, K after Coral restarted" fold (selected and not), a sleeping row drawn as a row, and an awake row,
// the row's height and the boxes of its mark, name, model line and task line are the same at rest and under the mouse, with Show model on and off, at 1280 and on
// a 390 phone, dark and light. Drives Chrome over CDP through agent_view_harness.js; WebKit is not driven here (no Coral.app or webview from an agent shell).
const { connect } = require('./agent_view_harness');
const { framesJs, coralReady } = require('./helpers/wait');

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const found = [];
    let measured = 0, geometryFailures = 0;
    const shot = require('./helpers/browser_shot')(Page);
    const base = o => Object.assign({ name: 'coral-go', display_name: '', agent_type: 'claude', summary: 'Review diff', model: 'claude-opus-5-5', effort: 'high', branch: 'main', repo_name: 'coral', working_directory: '/work/coral-project', context_pct: 10, working: false, waiting_for_input: false, not_started: false, stuck: false, sleeping: true, awaiting_user: false, done: false, board_project: 'sleepy-team', board_unread: 0, staleness_seconds: 3600 }, o);
    // One team with an awake orchestrator and six sleeping workers: more than three asleep fold into the summary row; three of them came back asleep after a restart.
    const ROWS = [
        base({ session_id: 'a1', display_name: 'Orchestrator', sleeping: false, working: true, staleness_seconds: 30, board_task: { id: 7, title: 'Plan the release', status: 'in_progress' } }),
        base({ session_id: 's1', display_name: 'Security Reviewer', sleep_reason: 'coral_stopped' }),
        base({ session_id: 's2', display_name: 'QA Reviewer 2', sleep_reason: 'coral_stopped' }),
        base({ session_id: 's3', display_name: 'Frontend Dev', sleep_reason: 'coral_stopped', board_task: { id: 8, title: 'Sidebar rows', status: 'in_progress' } }),
        base({ session_id: 's4', display_name: 'Backend Dev' }),
        base({ session_id: 's5', display_name: 'release-engineering-coordinator-4' }),
        base({ session_id: 's6', display_name: 'Docs Writer' }),
        base({ session_id: 'b1', display_name: 'Lone Sleeper', board_project: 'other-team', board_is_orchestrator: true }), // asleep alone in its team: drawn as a row, not folded
    ];
    const PARTS = { mark: '.session-dot', name: '.session-label', model: '.session-model', line2: '.session-line2', task: '.session-task-line', status: '.session-status-line' };
    const boxes = (list, id) => ev(`(() => { const li = document.querySelector('${list} .session-group-item[data-session-id="${id}"]'); if (!li) return null;
        const r = li.getBoundingClientRect(), out = { row: [Math.round(r.height * 2) / 2] };
        for (const [k, sel] of Object.entries(${JSON.stringify(PARTS)})) { const e = li.querySelector(sel); if (!e || !e.getClientRects().length) continue; const b = e.getBoundingClientRect(); out[k] = [b.left - r.left, b.top - r.top, b.width, b.height].map(v => Math.round(v * 2) / 2); }
        return out; })()`);
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD }); await Page.addScriptToEvaluateOnNewDocument({ source: require('./helpers/phone_agents_mode').SOURCE });
        await Page.addScriptToEvaluateOnNewDocument({ source: `try { localStorage.setItem('coral-show-task', 'true'); localStorage.setItem('coral-group-team', 'true'); localStorage.setItem('coral-group-task', 'false'); localStorage.setItem('coral-teams-show-all', 'true'); localStorage.setItem('coral-sleeping-expanded:sleepy-team', 'true'); localStorage.setItem('coral-sleeping-expanded:other-team', 'true'); } catch (e) {}` });
        for (const [w, mobile] of [[1280, false], [390, true]]) {
            for (const model of ['true', 'false']) {
                for (const theme of ['dark', 'light']) {
                    const list = mobile ? '#mobile-session-list' : '#live-sessions-list';
                    const at = `${w}${mobile ? ' phone' : ''}, Show model ${model === 'true' ? 'on' : 'off'}, ${theme}`;
                    await Page.addScriptToEvaluateOnNewDocument({ source: `try { localStorage.setItem('coral-show-model', '${model}'); } catch (e) {}` });
                    await Emulation.setDeviceMetricsOverride({ width: w, height: mobile ? 844 : 900, deviceScaleFactor: 1, mobile }); await Emulation.setTouchEmulationEnabled({ enabled: false });
                    await Page.navigate({ url: process.env.CORAL_TEST_URL + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev);
                    await ev(`document.documentElement.dataset.theme = '${theme}'; true`);
                    for (const selected of ['s1', null]) {
                        await ev(`(() => { T.state.atWelcome = false; T.state.selectedTeam = null; T.state.currentSession = ${selected ? `{ type: 'live', name: 'coral-go', agent_type: 'claude', session_id: '${selected}' }` : 'null'}; T.state.liveSessions = ${JSON.stringify(ROWS)}; T.render.renderLiveSessions(T.state.liveSessions); return true; })()`);
        await require('./helpers/phone_teams_fixture').openPhoneTeams(ev);
                        if (mobile) await ev(`import((window.__coralStatic || '/static/') + 'mobile.js').then(m => { m.syncMobileAgentList(); return true; })`);
                        else {
                            await waitFor(`document.querySelectorAll('#live-sessions-list .desktop-team-row').length === 2`, `${at}: Teams rows ready`, 8000);
                            await ev(`(() => { for (const key of ['sleepy-team','other-team']) { const b = document.querySelector('#live-sessions-list [data-on-click="desktop-team-fold"][data-team="' + key + '"]'); if (b?.getAttribute('aria-expanded') === 'false') b.click(); } return true; })()`);
                        }
                        const ready = `(() => ({ fold: !!document.querySelector('${list} .sleeping-summary-row'), rows: ['a1','s1','s4','b1'].filter(id => document.querySelector('${list} .session-group-item[data-session-id="' + id + '"]')).length }))()`;
                        try { await waitFor(`(r => r.fold && r.rows === 4)(${ready})`, `${at}: the fold, open, with its sleeping rows`, 8000); } catch (e) { throw new Error(e.message + ' ' + JSON.stringify(await ev(ready))); }
                        const label = await ev(`(() => { const e = document.querySelector('${list} ${mobile ? '.sleeping-summary-label' : '.sleeping-summary-row .status-head-toggle'}'); return ${mobile ? "e?.textContent" : "e?.title"} || ''; })()`);
                        if (!/after Coral restarted/.test(label)) found.push(`${at}: the fold says what came back asleep (${JSON.stringify(label)})`);
                        for (const id of ['s1', 's4', 's5', 'b1', 'a1']) {
                            await client.Input.dispatchMouseEvent({ type: 'mouseMoved', x: w - 5, y: 5 }); await ev(framesJs(2));
                            await ev(`document.querySelector('${list} .session-group-item[data-session-id="${id}"]')?.scrollIntoView({ block: 'center' }); true`);
                            await ev(framesJs(2));
                            const p = await ev(`(() => { const e = document.querySelector('${list} .session-group-item[data-session-id="${id}"]'); if (!e) return null; const b = e.getBoundingClientRect(); return { x: b.left + b.width / 2, y: b.top + b.height / 2 }; })()`);
                            if (!p) { found.push(`${at}: row ${id} is missing`); continue; }
                            await ev(framesJs(2));
                            const rest = await boxes(list, id);
                            await client.Input.dispatchMouseEvent({ type: 'mouseMoved', x: p.x, y: p.y }); await ev(framesJs(2));
                            const hover = await boxes(list, id), shows = await ev(`(() => { const li = document.querySelector('${list} .session-group-item[data-session-id="${id}"]'); return { hovered: li.matches(':hover'), wake: [...li.querySelectorAll('.session-name-row > .btn')].some(b => b.getClientRects().length), kebab: !!li.querySelector('.sidebar-kebab-wrapper')?.getClientRects().length }; })()`);
                            measured++;
                            if (!shows.hovered) found.push(`${at}${selected ? ', s1 selected' : ''}: ${id} is not under the mouse`);
                            if (shows.wake) found.push(`${at}${selected ? ', s1 selected' : ''}: ${id} exposes an inline Wake/Sleep button; those actions belong in More`);
                            if (!mobile && !shows.kebab) found.push(`${at}${selected ? ', s1 selected' : ''}: ${id} shows its ⋯ under the mouse`);
                            if (id === 's1' && selected && !mobile && model === 'true') await shot(`hover-still-${theme}-${w}`);
                            for (const k of new Set([...Object.keys(rest), ...Object.keys(hover)])) {
                                // More overlays the time; even the name's width must stay fixed (#27723).
                                if (JSON.stringify(rest[k]) !== JSON.stringify(hover[k])) {
                                    geometryFailures++;
                                    found.push(`${at}${selected ? ', s1 selected' : ''}: ${id}'s ${k} moves under the mouse: rest ${JSON.stringify(rest[k])}, hover ${JSON.stringify(hover[k])}`);
                                }
                            }
                        }
                        await client.Input.dispatchMouseEvent({ type: 'mouseMoved', x: w - 5, y: 5 });
                        if (selected && model === 'true') { await ev(framesJs(2)); await shot(`hover-still-rest-${theme}-${w}`); }
                    }
                }
            }
        }
        // A touch screen has no hover: Wake and Sleep are in the row's ⋯ (agent_rows.css), never a shrunk button in the row; the ⋯ keeps its 44 px target (the tight button is for a mouse only; QA's SHOULD on task #24436).
        for (const [w, mobile] of [[390, true], [1024, false]]) {
            const list = mobile ? '#mobile-session-list' : '#live-sessions-list';
            await Emulation.setDeviceMetricsOverride({ width: w, height: 844, deviceScaleFactor: 1, mobile }); await Emulation.setTouchEmulationEnabled({ enabled: true, maxTouchPoints: 5 });
            await Page.navigate({ url: process.env.CORAL_TEST_URL + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev);
            await ev(`(() => { T.state.atWelcome = false; T.state.selectedTeam = null; T.state.currentSession = null; T.state.liveSessions = ${JSON.stringify(ROWS)}; T.render.renderLiveSessions(T.state.liveSessions); return true; })()`);
        await require('./helpers/phone_teams_fixture').openPhoneTeams(ev);
            if (mobile) await ev(`import((window.__coralStatic || '/static/') + 'mobile.js').then(m => { m.syncMobileAgentList(); return true; })`);
            else {
                await waitFor(`!!document.querySelector('#live-sessions-list [data-on-click="desktop-team-fold"][data-team="sleepy-team"]')`, 'touch Teams row ready', 8000);
                await ev(`(() => { const b = document.querySelector('#live-sessions-list [data-on-click="desktop-team-fold"][data-team="sleepy-team"]'); if (b?.getAttribute('aria-expanded') === 'false') b.click(); return true; })()`);
            }
            const touch = `(() => { const li = document.querySelector('${list} .session-group-item[data-session-id="s1"]'); if (!li) return { coarse: matchMedia('(pointer: coarse)').matches, row: false };
                const wake = [...li.querySelectorAll('.session-name-row > .btn')].filter(b => b.getClientRects().length).map(b => [b.dataset.mode, Math.round(b.getBoundingClientRect().height)]), k = li.querySelector('.sidebar-kebab-btn'), kb = k && k.getClientRects().length ? k.getBoundingClientRect() : null;
                return { coarse: matchMedia('(pointer: coarse)').matches, row: true, wake, kebab: kb ? [Math.round(kb.width), Math.round(kb.height)] : null }; })()`;
            try { await waitFor(`(r => r.coarse && r.row)(${touch})`, `${w} touch: the sleeping row`, 8000); } catch (e) { throw new Error(e.message + ' ' + JSON.stringify(await ev(touch))); }
            const t = await ev(touch);
            if (t.wake.some(([, h]) => h < 44)) found.push(`${w} touch: no row button under a 44 px target ${JSON.stringify(t.wake)}`);
            if (!t.kebab || t.kebab[0] < 44 || t.kebab[1] < 44) found.push(`${w} touch: the ⋯ that holds Wake is a 44 px target ${JSON.stringify(t.kebab)}`);
        }
        await Emulation.setTouchEmulationEnabled({ enabled: false });
        if (found.length) { console.log(found.map(f => 'FAIL ' + f).join('\n')); throw new Error(`${found.length} assertion failures; ${geometryFailures} geometry changes across ${measured} hovers`); }
        console.log(`PASS ${measured} hovers, and on touch no row button under 44 px (Wake in the 44 px ⋯): a sleeping row in the fold (selected and not), a sleeping row and an awake row keep their height, mark, name, model and task boxes under the mouse, Show model on and off, 1280 and 390, dark and light`);
    } finally { await client.close(); }
})().catch(e => { console.error('FAIL', e.stack || e.message); process.exit(1); });
