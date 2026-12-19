// #15777: an agent whose CLI exited has one visible word, Ended, with its team's Asleep moon (#27635).
// Keyboard focus keeps the chip beside Restart and Sleep. Wake is in More (#27723).
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: require('./helpers/phone_agents_mode').SOURCE }); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        await Page.navigate({ url: BASE }); await Page.loadEventFired(); await install();
        await ev(`localStorage.clear(); localStorage.setItem('coral-teams-show-all', 'true'); true`); // one-team is all asleep, so it is behind the Asleep row unless that is open (task #26576)
        await ev(`(() => {
            const m = window.__m;
            for (const id of Object.keys(m.agents)) delete m.agents[id];
            m.add('ended-one', 'E', 3, { sleeping: true, sleep_reason: 'agent_exited', board_project: 'one-team' });
            m.add('nap-one', 'N', 3, { sleeping: true, board_project: 'one-team' });
            T.state.liveSessions = Object.values(m.agents).map(a => m.entry(a));
            T.render.renderLiveSessions(T.state.liveSessions);
            return true;
        })()`);
        await require('./helpers/phone_teams_fixture').openPhoneTeams(ev);
        await waitFor(`!!document.querySelector('#live-sessions-list .desktop-team-fold')`, 'the team row', 5000);
        await ev(`(() => { const b = document.querySelector('#live-sessions-list .desktop-team-fold'); if (b && b.getAttribute('aria-expanded') !== 'true') b.click(); return true; })()`);
        await waitFor(`!!document.querySelector('.session-group-item[data-session-id="ended-one-id"]')`, 'the ended agent\'s row', 5000);
        const read = () => ev(`(() => { const li = document.querySelector('.session-group-item[data-session-id="ended-one-id"]'), row = li.querySelector('.session-name-row');
            const words = [...row.querySelectorAll('.terminal-gone-chip, .session-state-pill, .btn')].filter(e => e.textContent.trim()).map(e => ({ text: e.textContent.trim(), shown: e.getClientRects().length > 0 && getComputedStyle(e).visibility !== 'hidden', title: e.title || '' }));
            return { words, shownWords: words.filter(w => w.shown).map(w => w.text), dotShown: getComputedStyle(li.querySelector('.session-dot')).visibility !== 'hidden', mark: li.querySelector('.session-dot').getAttribute('aria-label'), moon: getComputedStyle(li.querySelector('.session-dot'), '::before').content }; })()`);
        for (const [width, height, mobile] of [[1280, 800, false], [390, 844, true]]) {
            await Emulation.setDeviceMetricsOverride({ width, height, deviceScaleFactor: 1, mobile });
            await Emulation.setTouchEmulationEnabled({ enabled: mobile });
            await ev(`T.render.renderLiveSessions(T.state.liveSessions); true`);
        await require('./helpers/phone_teams_fixture').openPhoneTeams(ev);
            await waitFor(`(() => { const c = document.querySelector('.session-group-item[data-session-id="ended-one-id"] .terminal-gone-chip'); return !!c && c.getClientRects().length > 0; })()`, 'the Ended chip laid out at ' + width, 5000);
            const r = await read();
            const all = r.words.map(w => w.text);
            assert.ok(!all.includes('Sleeping'), `${width}: no Sleeping pill on an ended row: ${JSON.stringify(all)}`);
            assert.deepEqual(r.shownWords, ['Ended'], `${width}: at rest the row says one word, Ended: ${JSON.stringify(r.words)}`);
            assert.equal(r.words.find(w => w.text === 'Ended').title, 'Its program exited; Restart starts it again', `${width}: the tooltip says why`);
            for (const action of ['Restart', 'Sleep']) assert.ok(all.includes(action), `${width}: the row includes ${action}`);
            assert.ok(r.dotShown && r.mark === 'Asleep' && r.moon === '"☾"', `${width}: the team row keeps its Asleep moon (#27635) ` + JSON.stringify(r));
        }
        console.log('   ✓ an ended team row shows its moon and says Ended alone');

        // Keep focus on the chip when the adjacent actions appear.
        await Emulation.setDeviceMetricsOverride({ width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
        await Emulation.setTouchEmulationEnabled({ enabled: false });
        await ev(`T.render.renderLiveSessions(T.state.liveSessions); true`);
        await require('./helpers/phone_teams_fixture').openPhoneTeams(ev);
        const row = '#live-sessions-list .session-group-item[data-session-id="ended-one-id"]';
        await ev(`document.querySelector('${row} .terminal-gone-chip').focus(); true`);
        await waitFor(`(() => {
            const li = document.querySelector('${row}');
            const shown = [...li.querySelectorAll('.session-name-row > .btn, .terminal-gone-chip')]
                .filter(e => e.checkVisibility({ visibilityProperty: true })).map(e => e.textContent.trim()).sort();
            return document.activeElement === li.querySelector('.terminal-gone-chip') && shown.join('|') === 'Ended|Restart|Sleep';
        })()`, 'Restart and Sleep beside the focused Ended chip', 4000);
        const more = `document.querySelector('${row} .sidebar-kebab-btn')`;
        await ev(`${more}.focus(); true`);
        const enter = { key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 };
        await client.Input.dispatchKeyEvent({ ...enter, type: 'keyDown', text: '\r' });
        await client.Input.dispatchKeyEvent({ ...enter, type: 'keyUp' });
        await waitFor(`document.getElementById(${more}.getAttribute('aria-controls'))
            ?.querySelector('button[data-mode="wake"][data-session-id="ended-one-id"]:enabled')
            ?.checkVisibility({ visibilityProperty: true })`, 'Wake is available through the ended agent’s More menu', 4000);
        console.log('   ✓ focus keeps Ended beside Restart and Sleep, with Wake in More');
        console.log('\nAll ended-one-word checks passed');
    } finally {
        await client.close();
    }
})().catch(err => { console.error(err); process.exit(1); });
