// Task #26953 S2: clicking an agent row focuses the composer by design, Esc in the empty composer
// immediately returns focus to the selected agent row so Up/Down walk the list (even before F6/arrows
// were ever pressed), and the single Tab stop in the agent list lands on the selected agent (including
// with Task grouping / On a task / No task rows).
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const { coralReady, nextFrame } = require('./helpers/wait');
const BASE = require('./test_base').BASE;

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install, select } = await connect();
    const { Input } = client;
    const pressKey = async (key, code, vk) => {
        await Input.dispatchKeyEvent({ type: 'rawKeyDown', key, code, windowsVirtualKeyCode: vk });
        await Input.dispatchKeyEvent({ type: 'keyUp', key, code, windowsVirtualKeyCode: vk });
    };
    const clickEl = async sel => {
        await ev(`document.querySelector(${JSON.stringify(sel)}).scrollIntoView({ block: 'center' }); true`);
        await nextFrame(ev);
        const pt = await ev(`(() => { const r = document.querySelector(${JSON.stringify(sel)}).getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`);
        await Input.dispatchMouseEvent({ type: 'mousePressed', button: 'left', clickCount: 1, ...pt });
        await Input.dispatchMouseEvent({ type: 'mouseReleased', button: 'left', clickCount: 1, ...pt });
    };
    try {
        await Page.enable();
        await Page.addScriptToEvaluateOnNewDocument({
            source: PRELOAD + `\nlocalStorage.setItem('coral-live-view-mode', 'chat'); localStorage.setItem('coral-group-team', 'true'); localStorage.setItem('coral-group-task', 'true'); localStorage.setItem('coral-kbd-hint', 'done'); localStorage.removeItem('coral-desktop-agent-view');`
        });
        await Emulation.setDeviceMetricsOverride({ width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
        await Page.navigate({ url: BASE + '/' });
        await Page.loadEventFired();
        await install();
        await coralReady(ev, 'startup', 'liveList', 'liveListLoaded', 'settings');

        await ev(`(async () => {
            await import((window.__coralStatic || '/static/') + 'status_groups.js');
            window.__m.agents = {};
            window.__m.add('orch-a', 'O', 2, { sleeping: false, board_project: 'tide-desk', board_is_orchestrator: true, display_name: 'Orchestrator' });
            window.__m.add('dev-a', 'D', 2, { sleeping: false, board_project: 'tide-desk', display_name: 'Dev A', board_task: { id: 101, title: 'Fix layout', status: 'in_progress' } });
            window.__m.add('rev-a', 'R', 2, { sleeping: false, board_project: 'tide-desk', display_name: 'Reviewer' });
            window.__m.add('qa-a', 'Q', 2, { sleeping: false, board_project: 'tide-desk', display_name: 'QA' });
            T.state.liveSessions = Object.values(window.__m.agents).map(a => ({ ...window.__m.entry(a) }));
            T.render.renderLiveSessions(T.state.liveSessions);
            document.querySelector('#live-sessions-list')?.closest('.sidebar-section')?.classList.remove('collapsed');
            return true;
        })()`);
        await ev(`for (let i = 0, b; i < 10 && (b = document.querySelector('#live-sessions-list .desktop-team-row:not(.is-open) [data-on-click="desktop-team-fold"]')); i++) b.click(); true`); // the desktop list is Teams (#27886): a team's task-split rows are drawn once it is open
        await waitFor(`document.querySelectorAll('#live-sessions-list li.session-group-item[data-in="1"]').length >= 3`, 'task-split rows rendered', 8000);
        await select('orch-a');

        // 1. Click "QA" row (under No task, NOT the first row after No task) with real mouse click
        await clickEl(`#live-sessions-list li.session-group-item[data-name="qa-a"]`);
        await waitFor(`document.activeElement?.id === 'command-input'`, 'mouse click focuses composer by design', 5000);
        await nextFrame(ev);

        // 2. Only ONE agent row in the list may have tabindex="0", and it must be the selected agent (qa-a)
        const stopsAfterClick = await ev(`(() => {
            const items = [...document.querySelectorAll('#live-sessions-list li.session-group-item')];
            return {
                tabStops: items.filter(el => el.tabIndex === 0).map(el => el.dataset.name),
                active: items.filter(el => el.classList.contains('active')).map(el => el.dataset.name),
            };
        })()`);
        assert.deepEqual(stopsAfterClick.active, ['qa-a'], 'qa-a must be active: ' + JSON.stringify(stopsAfterClick));
        assert.deepEqual(stopsAfterClick.tabStops, ['qa-a'], 'only the selected agent row (qa-a) may be tabindex=0 after click: ' + JSON.stringify(stopsAfterClick));

        // 3. Same invariant must hold after a full list re-render (oneRowStop on data-in="1" rows)
        await ev(`T.render.renderLiveSessions(T.state.liveSessions); true`);
        await nextFrame(ev);
        const stopsAfterRedraw = await ev(`[...document.querySelectorAll('#live-sessions-list li.session-group-item')].filter(el => el.tabIndex === 0).map(el => el.dataset.name)`);
        assert.deepEqual(stopsAfterRedraw, ['qa-a'], 'only selected agent row (qa-a) may be tabindex=0 after full redraw: ' + JSON.stringify(stopsAfterRedraw));

        // 4. Press Escape in the empty composer (no prior F6/arrow used!) -> focus returns to qa-a in the list
        await ev(`document.getElementById('command-input').focus(); true`);
        await pressKey('Escape', 'Escape', 27);
        await waitFor(`document.activeElement?.closest?.('.session-group-item')?.dataset.name === 'qa-a'`, 'Esc in empty composer returns focus to selected agent row', 5000);

        // 5. ArrowUp immediately walks the list from qa-a to rev-a
        await pressKey('ArrowUp', 'ArrowUp', 38);
        await waitFor(`document.activeElement?.closest?.('.session-group-item')?.dataset.name === 'rev-a'`, 'ArrowUp walks list after Esc from composer', 4000);

        // 6. Now click dev-a with mouse (even after keyboard walked to rev-a): Esc must return to dev-a, not stale rev-a
        await clickEl(`#live-sessions-list li.session-group-item[data-name="dev-a"]`);
        await waitFor(`document.activeElement?.id === 'command-input'`, 'second mouse click focuses composer', 5000);
        const stopsSecond = await ev(`[...document.querySelectorAll('#live-sessions-list li.session-group-item')].filter(el => el.tabIndex === 0).map(el => el.dataset.name)`);
        assert.deepEqual(stopsSecond, ['dev-a'], 'tabindex=0 moves to newly clicked agent dev-a: ' + JSON.stringify(stopsSecond));
        await pressKey('Escape', 'Escape', 27);
        await waitFor(`document.activeElement?.closest?.('.session-group-item')?.dataset.name === 'dev-a'`, 'Esc returns to newly clicked dev-a, not stale rev-a', 5000);

        console.log('PASS S2 agent list click + Esc return + selected-agent Tab stop');
    } finally {
        await client.close();
    }
})().catch(e => { console.error(e); process.exit(1); });
