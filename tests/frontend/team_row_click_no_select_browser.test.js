// Task #28083 (QA Reviewer 2 on #28003, the Operator's report): after a click on a team row in the Teams view, the team's awake count ("21") looked text-selected.
// A click or double-click on the row's name, count or activity line folds the team; it must not leave the row's words selected (a selection there reads as a
// highlight on the count). At 1280, real mouse presses through CDP on the count, the name and the activity line; the agents' own rows and the chat keep their text selectable.
// Chrome does not select a word inside a button on a double-click, so the presses pass here before the fix too; the Operator's shot came from the Mac app's web view,
// where the count was selected. The computed user-select of the header line is the check that guards it in Chrome. Isolated dev server, the harness's stand-in agents.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;
const { framesJs } = require('./helpers/wait');
(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const { Input } = client;
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        await Emulation.setDeviceMetricsOverride({ width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
        await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install();
        await ev(`(() => { localStorage.setItem('coral-desktop-agent-view', 'teams'); localStorage.setItem('coral-group-team', 'true'); localStorage.setItem('coral-group-task', 'true'); localStorage.removeItem('coral-status-folded'); localStorage.removeItem('coral-sidebar-width'); return true; })()`);
        await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install();
        await ev(`(() => { window.__m.agents = {};
            const names = ['Orchestrator', 'Backend Dev', 'DevOps', 'Frontend Dev', 'Security'];
            for (const [i, name] of names.entries()) window.__m.add(name, name[0], 3, { board_project: 'coral-go-team', display_name: name, board_is_orchestrator: i === 0, sleeping: false });
            T.state.liveSessions = Object.values(window.__m.agents).map(a => ({ ...window.__m.entry(a), model: 'claude-opus-5-5', working: a.name === 'Backend Dev', sleeping: false, board_task: a.name === 'DevOps' ? { id: 1, title: 'Work' } : null }));
            T.render.renderLiveSessions(T.state.liveSessions); return true; })()`);
        await ev(`(() => { document.querySelector('#live-sessions-list').closest('.sidebar-section')?.classList.remove('collapsed'); return true; })()`); // the harness's Agents section starts folded
        await waitFor(`!!document.querySelector('.desktop-team-row .desktop-team-count') && document.querySelector('.desktop-team-row').getBoundingClientRect().width > 150`, 'the team row with its awake count, on screen', 8000);

        const centre = sel => ev(`(() => { const r = document.querySelector(${JSON.stringify(sel)}).getBoundingClientRect(); return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) }; })()`);
        const press = async ({ x, y }, clicks) => {
            await Input.dispatchMouseEvent({ type: 'mouseMoved', x, y });
            for (let n = 1; n <= clicks; n++) {
                await Input.dispatchMouseEvent({ type: 'mousePressed', x, y, button: 'left', buttons: 1, clickCount: n });
                await Input.dispatchMouseEvent({ type: 'mouseReleased', x, y, button: 'left', buttons: 0, clickCount: n });
            }
        };
        // what of the team row is selected: the selected words, and whether the selection touches the row
        const inRow = `(() => { const s = getSelection(), row = document.querySelector('.desktop-team-row'); const touches = s.rangeCount > 0 && !s.isCollapsed && [...Array(s.rangeCount).keys()].some(i => s.getRangeAt(i).intersectsNode(row.querySelector('.desktop-team-line'))); return { text: s.toString().trim(), touches }; })()`;
        for (const [what, sel] of [['the awake count', '.desktop-team-row .desktop-team-count'], ['the team name', '.desktop-team-row .desktop-team-head strong'], ['the activity line', '.desktop-team-row .desktop-team-pulse']]) {
            for (const clicks of [1, 2, 3]) {
                await ev(`getSelection().removeAllRanges(), true`);
                await waitFor(`!!document.querySelector(${JSON.stringify(sel)})`, `${what} is drawn`, 4000);
                await press(await centre(sel), clicks);
                await ev(framesJs(3));
                const got = await ev(inRow);
                if (process.env.CORAL_SCREENSHOT_DIR && clicks === 2 && what === 'the awake count') { const fs = require('node:fs'); fs.mkdirSync(process.env.CORAL_SCREENSHOT_DIR, { recursive: true }); fs.writeFileSync(`${process.env.CORAL_SCREENSHOT_DIR}/team-count-dblclick-1280.png`, Buffer.from((await Page.captureScreenshot({ format: 'png', clip: { x: 0, y: 0, width: 420, height: 400, scale: 2 } })).data, 'base64')); } // after a double-click on the count
                assert.equal(got.touches, false, `1280: a ${['', 'click', 'double-click', 'triple-click'][clicks]} on ${what} leaves no text of the team row selected ${JSON.stringify(got)}`);
            }
        }

        // the agents' own rows keep their text: only the team's header line stops the selection
        const agentSelect = await ev(`(() => { const row = document.querySelector('.desktop-team-row'); if (!row.querySelector('.desktop-team-agents')) row.querySelector('[data-on-click="desktop-team-fold"]').click(); return true; })()`);
        assert.equal(agentSelect, true);
        await waitFor(`!!document.querySelector('.desktop-team-row .desktop-team-agents .session-group-item')`, 'the team opens with its agents', 4000);
        const us = await ev(`(() => { const a = document.querySelector('.desktop-team-agents .session-group-item'); return { line: getComputedStyle(document.querySelector('.desktop-team-line')).userSelect, chat: getComputedStyle(document.body).userSelect, agentsList: getComputedStyle(document.querySelector('.desktop-team-agents')).userSelect }; })()`);
        assert.equal(us.line, 'none', '1280: the team header line is not text to select ' + JSON.stringify(us));
        assert.notEqual(us.chat, 'none', '1280: the page keeps its text selectable ' + JSON.stringify(us));
        assert.notEqual(us.agentsList, 'none', '1280: the team\'s agent list does not inherit the header\'s no-select ' + JSON.stringify(us));
        console.log('PASS a click, double-click or triple-click on a team row\'s count, name or activity line selects no text; the rest of the page keeps its text selectable');
    } finally { await client.close(); }
})().catch(e => { console.error(e); process.exit(1); });
