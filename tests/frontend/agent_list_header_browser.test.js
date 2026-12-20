// The agent list's header (#6597, the operator's): no summary line under Search and no Clear link beside it; the blue dot on Display options shows only when a real filter (state, board
// machine) narrows the list, never for a show/hide display setting (provider, model, thinking level, branches, summaries) and not for a sort. 1280 and 390 px. Six agents on two teams.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;
const { guardSettings } = require('./helpers/settings_guard');
const { coralReady } = require('./helpers/wait');

const uid = n => '0000' + String(n).padStart(4, '0') + '-0000-4000-8000-000000000000';
const SESSIONS = Array.from({ length: 6 }, (_, i) => {
    const n = i + 1;
    return { name: 'ag-' + n, session_id: uid(n), agent_type: 'claude', server: 'local', status: 'idle', summary: 'Task ' + n, display_name: 'Agent ' + n, working_directory: '/repo/' + (n % 2 ? 'team-a' : 'team-b'), branch: 'main',
        board_project: n % 2 ? 'team-a' : 'team-b', staleness_seconds: 100 * n, token_cost_usd: n, working: n === 2, waiting_for_input: n === 1, sleeping: false };
});

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    await Page.addScriptToEvaluateOnNewDocument({ source: require('./helpers/phone_agents_mode').SOURCE }); // This suite exercises individual agent rows.

    const guard = await guardSettings(); // the display switches this suite flips are put back (#9869: it left a setting changed on a Windows run)
    const shot = async name => { const d = process.env.CORAL_SCREENSHOT_DIR; if (!d) return; await ev(`document.querySelectorAll('.notification-toast, .toast').forEach(e => e.remove()); true`); fs.mkdirSync(d, { recursive: true }); fs.writeFileSync(`${d}/${name}.png`, Buffer.from((await Page.captureScreenshot({ format: 'png' })).data, 'base64')); };
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        for (const [w, h, mobile, header, bar] of [[1280, 900, false, '.sidebar-header', '#agent-list-bar'], [390, 844, true, '.mobile-list-header', '#mobile-agent-list-bar']]) {
            const at = `at ${w}px: `;
            await Emulation.setDeviceMetricsOverride({ width: w, height: h, deviceScaleFactor: 1, mobile }); await Emulation.setTouchEmulationEnabled({ enabled: mobile });
            await Page.navigate({ url: BASE }); await Page.loadEventFired(); await install();
            await coralReady(ev, 'startup', 'liveList', 'settings');
            await ev(`(async () => { const st = window.__coralStatic || '/static/'; const ws = await import(st + 'websocket.js'); const render = await import(st + 'render.js'); const { state } = await import(st + 'state.js');
                if (state.coralWs) { state.coralWs.onclose = null; state.coralWs.onmessage = null; try { state.coralWs.close(); } catch {} }
                localStorage.clear(); state.hub = false; window.__T = { ws, render, state };
                ws.handleCoralMessage({ type: 'coral_update', servers: [], sessions: ${JSON.stringify(SESSIONS)} }); render.flushLiveSessionsRender(); render.renderLiveSessions(state.liveSessions); return true; })()`);
            if (!mobile) { // Desktop defaults to Teams (#27886): open both folded teams (re-querying after each redraw) so their six agent rows are visible.
                await waitFor(`document.querySelectorAll('#live-sessions-list .desktop-team-fold').length === 2`, 'two desktop teams', 8000);
                await ev(`(() => { for (let b; (b = document.querySelector('#live-sessions-list .desktop-team-fold[aria-expanded="false"]')); ) b.click(); document.activeElement?.blur(); return true; })()`);
            }
            if (mobile) await require('./helpers/phone_teams_fixture').openPhoneTeams(ev);
            await waitFor(`document.querySelectorAll('#live-sessions-list .session-group-item, #mobile-session-list .session-group-item').length === 6`, 'six agents', 8000);
            const dot = () => ev(`(() => { const b = document.querySelector('${header} [data-display-badge]'); return !!b && !b.hidden && b.getClientRects().length > 0; })()`);
            const label = () => ev(`(() => { const b = document.querySelector('${header} [data-display-button]'); return b.innerText.trim() + '|' + b.getAttribute('aria-label'); })()`); // an icon with no words (the Operator 18:31Z, task #22208): its name says the grouping and the filters
            const gone = async what => {
                assert.equal(await ev(`document.querySelector('${header} [data-agent-list-summary]')`), null, at + 'no summary line ' + what);
                assert.equal(await ev(`document.querySelector('${header} .agent-list-summary-clear')`), null, at + 'no Clear link ' + what);
                assert.equal(await ev(`/ hidden ·| hidden$|Sort:/.test(document.querySelector('${header}').innerText)`), false, at + 'no "... hidden" text in the header ' + what);
            };
            const panel = async open => { const isOpen = await ev(`document.querySelector('${header} [data-display-button]').getAttribute('aria-expanded') === 'true'`); if (isOpen !== open) await ev(`document.querySelector('${header} [data-display-button]').click(); true`); };

            // 1. nothing on: no line, no dot
            await gone('with nothing on');
            assert.equal(await dot(), false, at + 'no dot with nothing on');
            assert.match(await label(), /^\|Group and filter(: grouped by [A-Za-z, ]+)?$/);

            // 2. display settings only (what is left of them: Show computer; Group by is three boxes now, #21685): still no dot, no line. The switches are drawn only with servers to choose between, so they are flipped where they are in the panel (#9686 removed the other five)
            await panel(true);
            await waitFor(`!!document.querySelector('${header} [data-display-input="server"]')`, 'the display options', 8000);
            await ev(`(() => { const c = document.querySelector('${header} [data-display-input="server"]'); c.click(); return true; })()`);
            if (!mobile) {
            await waitFor(`!!document.querySelector('${bar} fieldset[data-group-by] input[data-box="server"]')`, 'the Group by boxes', 8000);
            await ev(`document.querySelector('${bar} fieldset[data-group-by] input[data-box="server"]').click(); true`); // a grouping is not a filter either (#21685)
            } else {
                assert.equal(await ev(`document.querySelectorAll('${bar} fieldset[data-group-by]').length`),0,'phone grouping controls stay absent');
            }
            await panel(false);
            await gone('after the display settings');
            assert.equal(await dot(), false, at + 'no dot for show/hide display settings');
            assert.match(await label(), /^\|Group and filter(: grouped by [A-Za-z, ]+)?$/);

            // 3. a sort is not a filter: no dot
            await panel(true);
            await waitFor(`!!document.querySelector('${bar} select[aria-label="Sort agents"], ${bar} .list-bar-sort')`, 'the sort', 8000);
            await ev(`(() => { const s = document.querySelector('${bar} select[aria-label="Sort agents"], ${bar} .list-bar-sort'); s.value = 'name'; s.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`);
            await panel(false);
            await gone('after a sort');
            assert.equal(await dot(), false, at + 'a sort does not narrow the list: no dot');

            // 4. a real filter: the dot, and a button name that says so; still no line
            await panel(true);
            await ev(`(() => { const s = document.querySelector('${bar} select[id$="-state"]'); s.value = 'needs_input'; s.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`);
            await panel(false);
            await gone('with a filter on');
            assert.equal(await dot(), true, at + 'a filter that narrows the list shows the dot');
            assert.match(await label(), /^\|Group and filter: (grouped by .+, )?1 filter on$/);
            assert.equal(await ev(`document.querySelectorAll('#live-sessions-list .session-group-item, #mobile-session-list .session-group-item').length`), 1, at + 'the list is narrowed to the one waiting agent');
            await shot(`agent-list-header-filter-${w}`);

            // 5. the panel's own Clear filters takes it away again
            await panel(true);
            await ev(`document.querySelector('${bar} .list-bar-clear-all').click(); true`);
            await panel(false);
            assert.equal(await dot(), false, at + 'cleared: no dot');
            assert.match(await label(), /^\|Group and filter(: grouped by [A-Za-z, ]+)?$/);
            await shot(`agent-list-header-clear-${w}`);

            // 6. what the list now holds is said politely when the person changes a filter or the search (#6612), and not when it only redraws
            const live = () => ev(`(() => { const e = document.querySelector('${header} [data-agent-list-live]'); return e ? { role: e.getAttribute('role'), polite: e.getAttribute('aria-live'), text: e.textContent, tiny: e.getBoundingClientRect().width <= 2 } : null; })()`);
            const l0 = await live();
            assert.deepEqual([l0.role, l0.polite, l0.tiny], ['status', 'polite', true], at + 'a polite status that draws nothing: ' + JSON.stringify(l0));
            assert.equal(l0.text, '', at + 'nothing said at load');
            await ev(`window.__liveMuts = 0; new MutationObserver(m => { window.__liveMuts += m.length; }).observe(document.querySelector('${header} [data-agent-list-live]'), { childList: true, characterData: true, subtree: true }); true`);
            await panel(true);
            await ev(`(() => { const s = document.querySelector('${bar} select[id$="-state"]'); s.value = 'needs_input'; s.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`);
            await waitFor(`document.querySelector('${header} [data-agent-list-live]').textContent === 'Showing 1 of 6 agents'`, 'the narrowed count said', 8000);
            await panel(false);
            const muts = await ev(`window.__liveMuts`);
            await ev(`window.__T.render.flushLiveSessionsRender(); window.__T.render.renderLiveSessions(window.__T.state.liveSessions); true`);
            await new Promise(r => setTimeout(r, 900)); // sleep-ok: nothing is said after a redraw the person did not cause, so there is no event to wait for; the wait is longer than the 500 ms settle
            assert.equal(await ev(`window.__liveMuts`), muts, at + 'a redraw says nothing again');
            await panel(true);
            await ev(`document.querySelector('${bar} .list-bar-clear-all').click(); true`);
            await waitFor(`document.querySelector('${header} [data-agent-list-live]').textContent === 'Showing all 6 agents'`, 'the cleared count said', 8000);
            // the search: typing says it once, when it settles
            const searchSel = mobile ? '.mobile-search-input' : '#agent-search-input';
            await ev(`window.__liveMuts = 0; (() => { const i = document.querySelector('${searchSel}'); i.focus(); for (const v of ['A', 'Ag', 'Agent', 'Agent 2']) { i.value = v; i.dispatchEvent(new Event('input', { bubbles: true })); } return true; })()`);
            await waitFor(`document.querySelector('${header} [data-agent-list-live]').textContent === 'Showing 1 of 6 agents'`, 'the search count said', 8000);
            assert.ok(await ev(`window.__liveMuts`) <= 2, at + 'four keystrokes are one announcement (a clear and a set): ' + await ev(`window.__liveMuts`));
            await ev(`(() => { const i = document.querySelector('${searchSel}'); i.value = ''; i.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
            await panel(false);
        }
        console.log('PASS agent list header: no summary line, the dot only for a real filter');
    } finally { await guard.restore(); await client.close(); }
})().catch(e => { console.error(e); process.exit(1); });
