// Task #26588: in the Teams view the keyboard walks every row of the agent list, up and down, and never sticks. A folder that holds only an asleep agent sits under a collapsed team: Up from that agent
// goes to its folder, then to the team row above it (a team row was no stop, so the keyboard stuck there), and Down walks back the same way. Real key events (Input.dispatchKeyEvent) at 1280.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const { coralReady } = require('./helpers/wait');
const BASE = require('./test_base').BASE;
(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const { Input } = client;
    const VK = { ArrowDown: 40, ArrowUp: 38 };
    const press = async k => { await Input.dispatchKeyEvent({ type: 'rawKeyDown', key: k, code: k, windowsVirtualKeyCode: VK[k] }); await Input.dispatchKeyEvent({ type: 'keyUp', key: k, code: k, windowsVirtualKeyCode: VK[k] }); };
    const where = () => ev(`(() => { const a = document.activeElement; const r = a && (a.closest('.desktop-team-row') ? 'team:' + a.closest('.desktop-team-row').querySelector('strong').textContent : a.closest('.session-group-header') ? 'folder:' + (a.closest('.session-group-header').dataset.group || '') : a.closest('.session-group-item') ? 'agent:' + a.closest('.session-group-item').dataset.name : a.closest('.sleeping-summary-row, .teams-asleep-row') ? 'fold' : a.tagName); return r || ''; })()`);
    // one key, then the new place: it waits for the focus to move (the key module loads on the first arrow) and gives up when it does not
    const step = async (k, from) => { await press(k); for (let i = 0; i < 40; i++) { const w = await where(); if (w !== from) return w; await ev(`new Promise(r => setTimeout(r, 50))`); } return from; };
    try {
        await Page.enable();
        await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD + `\nlocalStorage.setItem('coral-desktop-agent-view', 'teams'); localStorage.setItem('coral-group-team', 'true'); localStorage.removeItem('coral-kbd-hint');` });
        await Emulation.setDeviceMetricsOverride({ width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
        await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev);
        await ev(`(async () => {
            await import((window.__coralStatic || '/static/') + 'status_groups.js');
            window.__m.agents = {};
            const dirs = { 'Lead': '/work/atlas', 'Worker': '/work/atlas', 'Notes': '/work/notes', 'Plan Sprint': '/work/no_more_jira' };
            const entry = window.__m.entry; window.__m.entry = a => ({ ...entry.call(window.__m, a), model: 'claude-sonnet-5-5', working_directory: dirs[a.name] || '/work/x' });
            window.__m.add('Lead', 'L', 2, { sleeping: false, board_project: 'Atlas', board_is_orchestrator: true });
            window.__m.add('Worker', 'W', 2, { sleeping: false, board_project: 'Atlas', board_is_orchestrator: false });
            window.__m.add('Notes', 'N', 2, { sleeping: false });
            window.__m.add('Plan Sprint', 'P', 2, { sleeping: true });
            T.state.liveSessions = Object.values(window.__m.agents).map(a => ({ ...window.__m.entry(a), model: 'claude-sonnet-5-5' }));
            T.render.renderLiveSessions(T.state.liveSessions);
            document.querySelector('#live-sessions-list').closest('.sidebar-section').classList.remove('collapsed'); return true;
        })()`);
        await waitFor(`document.querySelectorAll('.desktop-team-row').length === 1 && !!document.querySelector('#live-sessions-list .session-group-item.sleeping')`, 'the team, the folders and the asleep agent', 8000);
        // The list is walked twice: without the folded 'Asleep · N' row (task #26576 may not be in the build) and with it, a button in a list row between the team and the folders.
        for (const withFold of [false, true]) {
            if (withFold) await ev(`document.querySelector('#live-sessions-list > .desktop-team-row').insertAdjacentHTML('afterend', '<li class="teams-show-all teams-asleep-row"><button type="button" class="btn" aria-expanded="false">Asleep · 1</button></li>'); true`);
            // the asleep agent's row has the keyboard, as in the Operator's photo
            await ev(`document.querySelector('#live-sessions-list .session-group-item.sleeping').focus(); true`);
            assert.equal(await where(), 'agent:Plan Sprint', 'the asleep agent has the keyboard: ' + await where());
            const up = [];
            let at = await where(); for (let i = 0; i < 8; i++) { const w = await step('ArrowUp', at); if (w === at) break; up.push(w); at = w; }
            assert.ok(up.some(w => w.startsWith('team:')), 'Up from the asleep agent reaches the team row, not stuck below it: ' + JSON.stringify(up));
            assert.equal(up.includes('fold'), withFold, (withFold ? 'the walk up stops on the folded Asleep row: ' : 'no Asleep row, no stop for it: ') + JSON.stringify(up));
            assert.equal(up[up.length - 1].split(':')[0], 'team', 'the walk up ends on the first row, the team: ' + JSON.stringify(up));
            const down = [];
            at = await where(); for (let i = 0; i < 8; i++) { const w = await step('ArrowDown', at); if (w === at) break; down.push(w); at = w; }
            assert.ok(down.includes('agent:Plan Sprint'), 'Down walks back through every row to the asleep agent: ' + JSON.stringify(down));
        }
        console.log('PASS Up and Down walk every agent-list row, the team row and the asleep agent included: ');
    } finally { await client.close(); }
})().catch(e => { console.error(e.message); process.exit(1); });
