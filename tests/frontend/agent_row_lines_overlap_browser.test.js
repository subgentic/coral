// Task #24015 (the Operator, Mac app v2.1.26: "Card is overlayed"): in the sidebar the Orchestrator row's "Message held" chip was drawn over its model line
// ("Opus 4.6 high"), neither readable. Task #23917 lets the name's line wrap so a chip goes under the name, but session.css fixes .session-name-row at
// height: 1rem, so the wrapped chip hung out of its line onto the model line below. A census of the agent rows' lines: for each row (a held message with a
// model and a task line, a long held name, a queued task, a usage limit, an ended agent, a plain one), with Show model and Show task on, no two of its text
// boxes intersect and every one stays inside the row; at sidebar 200, 240, 260, 275, 290 and its default width in a 1280 window and on a 700 px touch screen (a phone draws cards, task #24652), at 100% and 175% text.
// Drives Chrome over CDP through agent_view_harness.js; WebKit is not driven here (no Coral.app or webview from an agent shell).
const fs = require('node:fs');
const { connect } = require('./agent_view_harness');
const { framesJs } = require('./helpers/wait');

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const found = [];
    const shot = require('./helpers/browser_shot')(Page);
    const base = o => Object.assign({ name: 'coral-go', display_name: '', agent_type: 'claude', summary: 'Review diff', model: 'claude-opus-4-6', effort: 'high', branch: 'main', repo_name: 'coral', working_directory: '/work/coral-project', context_pct: 10, working: true, waiting_for_input: false, not_started: false, stuck: false, sleeping: false, awaiting_user: false, done: false, board_project: 'Dash-devbox-team', board_unread: 0, staleness_seconds: 30 }, o);
    const HELD = { why: 'a prompt is open', what: 'nudge' };
    const ROWS = [
        base({ session_id: 'h1', display_name: 'Orchestrator', board_unread: 2, skipped_send: HELD, board_task: { id: 96, title: 'We are going to work through the whole backlog today', status: 'in_progress' } }),
        base({ session_id: 'h2', display_name: 'release-engineering-coordinator-4', board_unread: 1, skipped_send: HELD }),
        base({ session_id: 'q1', display_name: 'Frontend Developer', board_task: { id: 97, title: 'Queued work', status: 'pending' } }),
        base({ session_id: 'u1', display_name: 'Backend Dev', usage_limit: true, usage_limit_reset: '2026-12-03T23:00:00Z', board_task: { id: 98, title: 'Limited', status: 'in_progress' } }),
        base({ session_id: 'e1', display_name: 'QA Engineer', sleeping: true, sleep_reason: 'agent_exited', working: false }),
        base({ session_id: 'p1', display_name: 'UI/UX', board_task: { id: 99, title: 'Plain row with a task', status: 'in_progress' } }),
        base({ session_id: 'z1', display_name: 'Orchestrator', model: 'claude-opus-5-5', sleeping: true, working: false }), // the Operator's second shot (team Enrichment-folder-paths): a sleeping Orchestrator, selected, under the mouse; its name went to line 2, over "Opus 5.5"
    ].map(r => r.session_id === 'h1' ? r : { ...r, board_project: 'team-' + r.session_id }); // a team each: a team's workers fold under its orchestrator, so each row leads its own team
    const BOXES = '.session-label, .session-name-row > .chip, .session-name-row > .status-queued, .session-name-row > .btn, .session-name-row .terminal-gone-chip, .session-time, .session-line2, .session-model, .session-task-line, .usage-limit-line > *, .session-startup-line';
    const census = list => ev(`(() => { const out = [];
        for (const li of document.querySelectorAll('${list} .session-group-item[data-session-id]')) {
            const r = li.getBoundingClientRect(), dot = li.querySelector('.session-dot')?.getBoundingClientRect(), nm = li.querySelector('.session-label')?.getBoundingClientRect();
            if (dot && nm && dot.height && !(nm.top <= dot.bottom && nm.bottom >= dot.top)) out.push(li.dataset.sessionId + ': the name is not on the first line beside its mark ' + JSON.stringify({ name: [Math.round(nm.top), Math.round(nm.bottom)], mark: [Math.round(dot.top), Math.round(dot.bottom)] }));
            const bx = [...li.querySelectorAll(${JSON.stringify(BOXES)})].filter(e => e.getClientRects().length && getComputedStyle(e).visibility !== 'hidden' && (e.textContent || '').trim())
                .map(e => { const b = e.getBoundingClientRect(); return { k: (e.className.baseVal ?? e.className).split(' ').slice(-1)[0] + ':' + e.textContent.trim().slice(0, 18), l: b.left, r: b.right, t: b.top, b: b.bottom }; });
            for (let i = 0; i < bx.length; i++) {
                const a = bx[i];
                if (a.b > r.bottom + 1 || a.t < r.top - 1) out.push(li.dataset.sessionId + ': ' + a.k + ' is outside its row ' + JSON.stringify({ box: [Math.round(a.t), Math.round(a.b)], row: [Math.round(r.top), Math.round(r.bottom)] }));
                for (let j = i + 1; j < bx.length; j++) {
                    const c = bx[j], w = Math.min(a.r, c.r) - Math.max(a.l, c.l), h = Math.min(a.b, c.b) - Math.max(a.t, c.t);
                    if (w > 1 && h > 1) out.push(li.dataset.sessionId + ': ' + a.k + ' and ' + c.k + ' overlap by ' + Math.round(w) + 'x' + Math.round(h));
                }
            }
        } return out; })()`);
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        await Page.addScriptToEvaluateOnNewDocument({ source: `try { localStorage.setItem('coral-show-model', 'true'); localStorage.setItem('coral-show-task', 'true'); localStorage.setItem('coral-group-team', 'true'); localStorage.setItem('coral-group-task', 'false'); localStorage.setItem('coral-teams-show-all', 'true'); } catch (e) {}` });
        const SETS = [['200', 1280, false], ['240', 1280, false], ['260', 1280, false], ['275', 1280, false], ['290', 1280, false], ['', 1280, false], ['', 700, true]]; /* touch rows at 700 px: at 600 px and narrower the phone draws cards (task #24652; phone_agents_cards checks them) */
        for (const [sw, w, mobile] of SETS) {
            for (const text of ['100%', '175%']) {
                const list = mobile ? '#mobile-session-list' : '#live-sessions-list';
                const at = `${mobile ? '700 touch' : `sidebar ${sw || 'default'} px at 1280`}, text ${text}`;
                await Page.addScriptToEvaluateOnNewDocument({ source: `try { ${sw ? `localStorage.setItem('coral-sidebar-width', '${sw}');` : `localStorage.removeItem('coral-sidebar-width');`} } catch (e) {}` });
                await Emulation.setDeviceMetricsOverride({ width: w, height: mobile ? 900 : 800, deviceScaleFactor: 1, mobile }); await Emulation.setTouchEmulationEnabled({ enabled: mobile });
                await Page.navigate({ url: process.env.CORAL_TEST_URL + '/' }); await Page.loadEventFired(); await install();
                await ev(`document.documentElement.style.fontSize = '${text}'; true`);
                await ev(`(async () => { T.state.atWelcome = false; T.state.selectedTeam = null; T.state.currentSession = { type: 'live', name: 'coral-go', agent_type: 'claude', session_id: 'z1' }; T.state.liveSessions = ${JSON.stringify(ROWS)}; T.render.renderLiveSessions(T.state.liveSessions); return true; })()`); // the sleeping Orchestrator is the selected agent (a sleeping row is drawn when it is the open one)
                if (mobile) await ev(`import((window.__coralStatic || '/static/') + 'mobile.js').then(m => { m.syncMobileAgentList(); return true; })`);
                // Desktop Teams (#27886) folds teams by default; expand any folded teams (re-querying after each redraw) while keeping phone-layout 700px compatible with isPhoneLayout().
                await waitFor(`document.querySelectorAll('${list} .desktop-team-fold').length >= ${ROWS.length} || document.querySelectorAll('${list} .session-group-item[data-session-id]').length >= ${ROWS.length - 1}`, at + ': the team or agent rows', 8000);
                await ev(`(() => { for (let b; (b = document.querySelector('${list} .desktop-team-fold[aria-expanded="false"]')); ) b.click(); document.activeElement?.blur(); return true; })()`);
                const ready = `(() => { const h = document.querySelector('${list} .session-group-item[data-session-id="h1"]'); return { rows: document.querySelectorAll('${list} .session-group-item[data-session-id]').length, task: !!h?.querySelector('.session-task-line'), model: !!h?.querySelector('.session-model'), show: ['model', 'task'].map(k => localStorage.getItem('coral-show-' + k)), ids: [...document.querySelectorAll('${list} .session-group-item[data-session-id]')].map(e => e.dataset.sessionId + (e.classList.contains('active') ? '*' : '')), sleep: [...document.querySelectorAll('${list} .sleeping-summary-row')].map(e => e.textContent.trim().slice(0, 50)), cur: T.state.currentSession && T.state.currentSession.session_id, welcome: T.state.atWelcome }; })()`;
                try { await waitFor(`(r => r.rows >= ${ROWS.length - 1} && r.task && r.model)(${ready})`, at + ': the rows with their lines', 8000); } catch (e) { throw new Error(e.message + ' ' + JSON.stringify(await ev(ready))); }
                await ev(framesJs(2));
                const held = await ev(`!!document.querySelector('${list} .session-group-item[data-session-id="h1"] .session-held-chip')`);
                if (!mobile && !held) found.push(`${at}: the Orchestrator row has its Message held chip`);
                for (const f of await census(list)) found.push(`${at}: ${f}`);
                if (!mobile) { // the sleeping Orchestrator selected, then each row under the mouse (Wake and ⋯ show there, the time goes)
                    await ev(`(() => { T.state.atWelcome = false; T.state.selectedTeam = null; T.state.currentSession = { type: 'live', name: 'coral-go', agent_type: 'claude', session_id: 'z1' }; T.render.renderLiveSessions(T.state.liveSessions); return true; })()`);
                    try { await waitFor(`!!document.querySelector('${list} .session-group-item.active[data-session-id="z1"]')`, at + ': the selected sleeping row', 6000); } catch (e) { throw new Error(e.message + ' ' + JSON.stringify(await ev(`(() => ({ rows: [...document.querySelectorAll('${list} .session-group-item[data-session-id]')].map(e => e.dataset.sessionId + (e.classList.contains('active') ? '*' : '')), sleepSum: [...document.querySelectorAll('${list} .sleeping-summary-row')].map(e => e.textContent.trim().slice(0, 40)), welcome: T.state.atWelcome, team: T.state.selectedTeam }))()`))); }
                    for (const id of ROWS.map(r => r.session_id)) {
                        const p = await ev(`(() => { const e = document.querySelector('${list} .session-group-item[data-session-id="${id}"]'); if (!e) return null; e.scrollIntoView({ block: 'center' }); const b = e.getBoundingClientRect(); return { x: b.left + b.width / 2, y: b.top + 8 }; })()`);
                        if (!p) continue;
                        await client.Input.dispatchMouseEvent({ type: 'mouseMoved', x: p.x, y: p.y }); await ev(framesJs(2));
                        for (const f of (await census(list)).filter(x => x.startsWith(id + ':'))) found.push(`${at}, under the mouse: ${f}`);
                    }
                    await client.Input.dispatchMouseEvent({ type: 'mouseMoved', x: w - 20, y: 700 });
                    if (text === '100%') await shot(`row-lines-selected-${sw || 'default'}`);
                }
                if (text === '100%') await shot(`row-lines-${mobile ? 'phone' : sw || 'default'}`);
            }
        }
        if (found.length) { console.log(found.map(f => 'FAIL ' + f).join('\n')); throw new Error('agent row lines overlap:\n' + found.join('\n')); }
        console.log('PASS agent rows: no chip, name, model or task line overlaps another, at sidebar 200, 240, 260, 275, 290, default and a 700 px touch screen, at 100% and 175% text');
    } finally { await client.close(); }
})().catch(e => { console.error('FAIL', e.stack || e.message); process.exit(1); });
