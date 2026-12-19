// #27995: a terminal's shared row menu and confirmation name the terminal, at desktop and phone widths.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;
const { coralReady } = require('./helpers/wait');
(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    await Page.enable();
    await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
    await Page.addScriptToEvaluateOnNewDocument({ source: require('./helpers/phone_agents_mode').SOURCE });
    try {
        for (const width of [1280, 390]) {
            await Emulation.setDeviceMetricsOverride({ width, height: 1000, deviceScaleFactor: 1, mobile: width < 700 });
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev);
            await ev(`window.__m.agents = {}; window.__m.add('Terminal', 'T', 1, { sleeping: false, agent_type: 'terminal', session_id: 'words-terminal' }); window.__m.add('Developer', 'A', 1, { sleeping: false, session_id: 'words-agent' }); window.switchNavTab('agents'); window._coralLoadLiveSessions().then(() => true)`);
            const root = width < 700 ? '#mobile-agent-list' : '#live-sessions-list';
            for (const [sid, noun] of [['words-terminal', 'terminal'], ['words-agent', 'agent']]) {
                const row = `${root} .session-group-item[data-session-id="${sid}"]`;
                await waitFor(`!!document.querySelector(${JSON.stringify(row)} + ' .sidebar-kebab-btn')`, 'the ' + noun + ' row', 10000);
                await ev(`document.querySelector(${JSON.stringify(row)} + ' .sidebar-kebab-btn').click(); true`);
                const menu = `${row} .sidebar-kebab-menu`;
                await waitFor(`!!document.querySelector(${JSON.stringify(menu)} + ' .overflow-menu-open-window')`, 'the drawn menu');
                if (process.env.CORAL_SCREENSHOT_DIR && noun === 'terminal') {
                    fs.mkdirSync(process.env.CORAL_SCREENSHOT_DIR, { recursive: true });
                    fs.writeFileSync(`${process.env.CORAL_SCREENSHOT_DIR}/terminal-menu-${width}.png`, Buffer.from((await Page.captureScreenshot({ format: 'png' })).data, 'base64'));
                }
                const actual = await ev(`(() => { const m = document.querySelector(${JSON.stringify(menu)}), a = m.querySelector('.overflow-menu-open-window'), k = m.querySelector('[data-on-click="agent-kill"]'); return { link: a.textContent.trim(), aria: a.getAttribute('aria-label'), stop: k.textContent.trim(), href: a.getAttribute('href') }; })()`);
                assert.deepEqual(actual, { link: 'Open ' + noun + ' tab', aria: 'Open ' + noun + ' tab', stop: 'Stop ' + noun, href: '/agent/' + sid }, width + ': menu words');
                await ev(`document.querySelector(${JSON.stringify(menu)} + ' [data-on-click="agent-kill"]').click(); true`);
                await waitFor(`getComputedStyle(document.getElementById('confirm-modal')).display !== 'none'`, 'confirmation');
                const said = await ev(`({ title: document.getElementById('confirm-modal-title').textContent.trim(), button: document.getElementById('confirm-modal-yes').textContent.trim(), message: document.getElementById('confirm-modal-message').textContent })`);
                assert.equal(said.title, 'Stop ' + noun); assert.equal(said.button, 'Stop ' + noun);
                assert.ok(said.message.includes("This ends the " + noun + "'s process."), said.message);
                await ev(`document.getElementById('confirm-modal-yes').previousElementSibling.click(); true`);
            }
        }
        console.log('PASS terminal and agent menu/confirm words at desktop and phone widths');
    } finally { await client.close(); }
})().catch(e => { console.error(e); process.exit(1); });
