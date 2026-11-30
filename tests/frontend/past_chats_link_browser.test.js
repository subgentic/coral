// The agent list had a "Past chats" button under it (#10055); the Operator clicked it by accident, so it is gone (task #22911). The sidebar has no such control at 1280 or 390, and All chats still opens from the Inbox's own list. Real isolated server, one agent.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { connect } = require('./agent_view_harness');
const { coralReady } = require('./helpers/wait');

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const shot = async name => { const d = process.env.CORAL_SCREENSHOT_DIR; if (!d) return; fs.mkdirSync(d, { recursive: true }); fs.writeFileSync(`${d}/${name}.png`, Buffer.from((await Page.captureScreenshot({ format: 'png' })).data, 'base64')); };
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        const tag = process.env.CORAL_SHOT_TAG || 'after';
        for (const [w, h, mobile] of [[1280, 800, false], [390, 844, true]]) {
            await Emulation.setDeviceMetricsOverride({ width: w, height: h, deviceScaleFactor: 1, mobile });
            await Page.navigate({ url: process.env.CORAL_TEST_URL + '/' }); await Page.loadEventFired(); await install();
            await coralReady(ev);
            await ev(`window.__m.add('past-bot', 'A', 2, { sleeping: false }); true`);
            await ev(`(() => { T.state.liveSessions = [window.__m.entry(window.__m.agents['past-bot-id'])]; T.render.renderLiveSessions(T.state.liveSessions); return true; })()`);
            await waitFor(`document.querySelectorAll('#live-sessions-list .session-group-item, #mobile-session-list .session-group-item').length >= 1`, 'the agent list', 8000);
            for (const theme of ['dark', 'light']) {
                await ev(`document.documentElement.setAttribute('data-theme', '${theme}'); true`);
                await shot(`${tag}-${w}-${theme}`);
            }
            if (process.env.CORAL_SHOT_TAG === 'before') continue; // evidence of the old build: the shots only
            const found = await ev(`({ byId: !!document.getElementById('agent-past-chats'), byAction: !!document.querySelector('[data-on-click="past-chats"]'), byWord: [...document.querySelectorAll('#sidebar button, #sidebar a, #mobile-session-list button, #live-sessions-list button')].some(b => /^\\s*Past chats\\s*$/.test(b.textContent)) })`);
            assert.deepEqual(found, { byId: false, byAction: false, byWord: false }, `${w} px: the agent list has no Past chats control (it was an accidental-click target, task #22911): ${JSON.stringify(found)}`);
        }
        console.log('1. the agent list has no Past chats button at 1280 or 390');
        await Emulation.setDeviceMetricsOverride({ width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
        await Page.navigate({ url: process.env.CORAL_TEST_URL + '/' }); await Page.loadEventFired(); await install();
        await coralReady(ev);
        await ev(`window.switchNavTab('hub-inbox'); true`);
        await waitFor(`document.body.getAttribute('data-nav-tab') === 'hub-inbox'`, 'the Inbox tab', 8000);
        await waitFor(`!!document.querySelector('.view-list-item[data-key="chats"]')`, 'the All chats folder in the Inbox list', 10000);
        await ev(`document.querySelector('.view-list-item[data-key="chats"]').click(); true`);
        await new Promise(r => setTimeout(r, 1500)); // sleep-ok: the folder's table draws after the click
        assert.ok(await ev(`[...document.querySelectorAll('h1, h2')].some(e => e.offsetParent && /^All chats/.test(e.textContent.trim()))`), 'All chats still opens from the Inbox list: the page is titled All chats');
        console.log('PASS the sidebar has no Past chats button; All chats opens from the Inbox');
    } finally { await client.close(); }
})().catch(e => { console.error(e.message); process.exitCode = 1; });
