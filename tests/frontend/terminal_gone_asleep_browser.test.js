// #3344: an agent Coral put to sleep because its terminal session is gone (sleep_reason
// 'terminal_gone' from the server) says "Terminal gone", not "Sleeping": the row's label and
// a "Terminal gone" chip that restarts it (as #3218's), and the composer says the terminal is
// gone. It stays in view rather than folded into the "N sleeping agents" row. A plain
// sleeping agent and an archived one are unchanged.
//
// Drives Chrome over CDP (chrome-remote-interface) through agent_view_harness.js; run_cdp_suites.mjs
// finds CDP suites by that name.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { coralReady, framesJs } = require('./helpers/wait');
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;

(async () => {
    const { client, Page, Emulation, ev, PRELOAD, install } = await connect();
    try {
        await Page.enable();
        await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        await Page.navigate({ url: BASE + '/agents' }); await Page.loadEventFired();
        await install();
        await coralReady(ev);

        await ev(`(async () => {
            window.__m.add('gone-a', 'G', 3, { sleeping: true, sleep_reason: 'terminal_gone' });
            window.__m.add('nap-b', 'N', 3, { sleeping: true });
            window.__m.add('ended-d', 'E', 3, { sleeping: true, sleep_reason: 'agent_exited' });
            window.__m.add('arch-c', 'A', 3, { archived: true, sleep_reason: 'terminal_gone' });
            window.T.render.renderLiveSessions(window.T.state.liveSessions);
            return true;
        })()`);
        // #12942: keep the restart chip alone for terminal-gone sleepers. Plain sleepers keep their pill, an ended agent says Ended alone (#15777); check both sidebar/list layouts.
        const failures = [];
        for (const [width, height, mobile] of [[1280, 800, false], [390, 844, true]]) {
            await Emulation.setDeviceMetricsOverride({ width, height, deviceScaleFactor: 1, mobile });
            await Emulation.setTouchEmulationEnabled({ enabled: mobile });
            for (const theme of ['dark', 'light']) {
                await ev(`document.documentElement.setAttribute('data-theme', '${theme}'); T.render.renderLiveSessions(T.state.liveSessions); true`);
                await ev(framesJs(2));
                const chips = await ev(`(() => { const info = id => [...document.querySelectorAll('.session-group-item[data-session-id="' + id + '"] .terminal-gone-chip, .session-group-item[data-session-id="' + id + '"] .session-state-pill')].map(e => e.textContent.trim());
                    return { gone: info('gone-a-id'), nap: info('nap-b-id'), ended: info('ended-d-id') }; })()`);
                if (chips.gone.join('|') !== 'Terminal gone') failures.push(`${width} ${theme}: terminal-gone row has duplicate state chips: ${JSON.stringify(chips.gone)}`);
                assert.deepEqual(chips.nap, [], 'a plain sleeper draws no chip: the sidebar v2 mock keeps a state pill for a usage limit only (#22105), the row still says Sleeping in its label (asserted below)');
                assert.deepEqual(chips.ended, ['Ended'], 'an ended agent says one word, Ended, with no Sleeping pill beside it (#15777)');
                if (process.env.CORAL_SCREENSHOT_DIR) {
                    fs.mkdirSync(process.env.CORAL_SCREENSHOT_DIR, { recursive: true });
                    fs.writeFileSync(`${process.env.CORAL_SCREENSHOT_DIR}/terminal-gone-${width}-${theme}.png`, Buffer.from((await Page.captureScreenshot({ format: 'png' })).data, 'base64'));
                }
            }
        }
        const row = id => `document.querySelector('.session-group-item[data-session-id="${id}"]')`;
        const rows = await ev(`(() => { const r = id => document.querySelector('.session-group-item[data-session-id="' + id + '"]');
            const info = id => { const e = r(id); return e ? { chip: !!e.querySelector('.terminal-gone-chip'), text: e.textContent.replace(/\\s+/g, ' '), aria: e.getAttribute('aria-label') || '' } : null; };
            return { gone: info('gone-a-id'), nap: info('nap-b-id'), arch: info('arch-c-id') }; })()`);
        assert.ok(rows.gone, 'the gone agent is in view, not folded into the sleeping row: ' + JSON.stringify(rows));
        // Since #10062 (e6e1c67a9) up to three sleeping agents of a group are rows, not a folded line: a plain sleeper is a row too, with no Terminal gone chip.
        assert.ok(rows.nap && rows.nap.chip === false && /Sleeping/.test(rows.nap.aria), 'a plain sleeping agent is a row without the Terminal gone chip: ' + JSON.stringify(rows.nap));
        assert.equal(rows.gone.chip, true, 'the gone agent has the Terminal gone chip');
        assert.equal(!!(rows.arch && rows.arch.chip), false, 'an archived agent does not, whatever the reason');
        const labels = await ev(`(async () => { const r = await import((window.__coralStatic||'/static/') + 'render.js');
            const s = id => window.T.state.liveSessions.find(x => x.session_id === id);
            return { gone: r.sessionStateInfo(s('gone-a-id')), nap: r.sessionStateInfo(s('nap-b-id')) }; })()`);
        assert.equal(labels.gone.key, 'sleeping', 'still asleep (counts, filters and Wake are unchanged)');
        assert.equal(labels.gone.label, 'Terminal gone');
        assert.equal(labels.nap.label, 'Sleeping');
        console.log('   ✓ row: "Terminal gone" label and chip for the gone agent only');

        // The composer of the selected gone agent says so; a plain sleeping agent still says sleeping.
        await ev(`localStorage.setItem('coral-live-view-mode', 'chat'); true`);
        const composer = async (name, id) => ev(`(async () => { window.selectLiveSession('${name}', 'claude', '${id}', 'local');
            await window.__coralReady.agentSelected('${id}');
            const bar = document.getElementById('sleeping-composer');
            return { shown: !bar.hidden, text: document.getElementById('sleeping-composer-text').textContent, gone: bar.classList.contains('is-terminal-gone'),
                restart: !document.getElementById('sleeping-restart-btn').hidden, wake: !document.getElementById('sleeping-wake-btn').hidden }; })()`);
        const g = await composer('gone-a', 'gone-a-id');
        assert.deepEqual(g, { shown: true, text: "This agent's terminal is gone", gone: true, restart: true, wake: false }, 'Restart only: there is no terminal to wake');
        const n = await composer('nap-b', 'nap-b-id');
        assert.deepEqual(n, { shown: true, text: 'This agent is sleeping', gone: false, restart: true, wake: true });
        console.log("   ✓ composer: says the terminal is gone, with Restart; a plain sleeper is unchanged");

        // The chip restarts the agent (as #3218's), not a row select.
        const restarted = await ev(`(async () => { window.__restarts = []; const orig = window.restartDirect;
            window.restartDirect = (...a) => { window.__restarts.push(a); };
            window.T.render.renderLiveSessions(window.T.state.liveSessions);
            ${row('gone-a-id')}.querySelector('.terminal-gone-chip').click();
            window.restartDirect = orig; return window.__restarts; })()`);
        assert.deepEqual(restarted, [['gone-a', 'claude', 'gone-a-id']]);
        console.log('   ✓ the chip restarts it');
        assert.deepEqual(failures, [], 'terminal-gone sleeper has one chip');
        console.log('PASS terminal_gone_asleep_browser');
    } finally {
        await client.close();
    }
})().catch(e => { console.error(e); process.exit(1); });
