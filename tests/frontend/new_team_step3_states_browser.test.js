// New team step 3 says what it is and what each menu holds (#9971 b, UI/UX's triage): one line at the top (everything here is optional), and under each menu item its state
// (Start: optional, Workflow: you approve goals (a new team starts on Operator approves goals, #11657), Health check: off: no stuck-agent checks, Messaging: on: other computers, both switches start on (#11788); #11368 gave the bare 'none' and 'off' their meaning), kept up as the settings change, so nobody opens a menu to find out. The tab keeps its name. 1280 px, isolated dev server.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const { install: installNT, T, openNewTeam, stubModels, N } = require('./helpers/new_team');
const BASE = require('./test_base').BASE;
const { coralReady } = require('./helpers/wait');

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const t = T(ev, waitFor);
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        await Emulation.setDeviceMetricsOverride({ width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
        await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev); await installNT(ev);
        await stubModels(ev); await openNewTeam(ev, waitFor);
        await t.to(3, { task: '' });
        // task #24302 (mock v6 section 5, point 11): no step paragraph and no status words under the tabs; the tab names alone, with the Advanced divider before Workflow
        const read = () => ev(`(() => ({ lead: !!document.querySelector('#team-start-host .team-start-lead'),
            states: [...document.querySelectorAll('#team-start-host .menu-item-state')].map(e => e.textContent),
            names: [...document.querySelectorAll('#team-start-host .settings-tab')].map(b => b.getAttribute('aria-label')),
            divider: (document.querySelector('#team-start-host .team-advanced-divider') || {}).textContent }))()`);
        let r = await read();
        assert.equal(r.lead, false, 'no paragraph over the step: ' + JSON.stringify(r));
        assert.deepEqual(r.states, [], 'no status words under the tabs: ' + JSON.stringify(r));
        assert.deepEqual(r.names, ['First task', 'How agents work', 'Check on agents', 'Share with other teams', 'Reusable instructions', 'Workers'], 'each tab keeps its name');
        assert.equal(r.divider, 'Advanced', 'the Advanced divider sits before Workflow');
        await ev(`(() => { const g = document.getElementById('team-goal'); g.value = 'Ship it'; g.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
        r = await read();
        assert.deepEqual(r.states, [], 'still none after a change: ' + JSON.stringify(r));
        if (process.env.CORAL_SCREENSHOT_DIR) { const fs = require('node:fs'); fs.mkdirSync(process.env.CORAL_SCREENSHOT_DIR, { recursive: true }); fs.writeFileSync(`${process.env.CORAL_SCREENSHOT_DIR}/new-team-step3-states.png`, Buffer.from((await Page.captureScreenshot({ format: 'png' })).data, 'base64')); }
        console.log('\nPASS New team step 3 has tab names only, no status words, an Advanced divider');
    } finally { await client.close(); }
})().catch(e => { console.error(e); process.exitCode = 1; });
