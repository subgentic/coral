// New team on a phone (#11401 b, from the Mobile Beta Tester's walk; changed by task #24302): the step line under the title is names without numbers (Name & folder > Members > Launch options) and stays within the screen, with
// the team's name beside the title and no step paragraph or folder line; Launch options' section picker says what it is, and carries the Advanced divider's sections. Isolated dev server, 390 px.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;
const { coralReady } = require('./helpers/wait');

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        await Emulation.setDeviceMetricsOverride({ width: 390, height: 844, deviceScaleFactor: 2, mobile: true }); await Emulation.setTouchEmulationEnabled({ enabled: true });
        await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install();
        await coralReady(ev, 'startup', 'liveList', 'liveListLoaded', 'settings');
        await ev(`window.showLaunchModal(); window._selectLaunchType('team'); true`);
        await waitFor(`(() => { const e = document.getElementById('launch-step-team'); return !!e && getComputedStyle(e).display !== 'none'; })()`, 'the team step', 8000);
        await ev(`(async () => { document.getElementById('team-board-name').value = 'demo-team'; const m = await import((window.__coralStatic || '/static/') + 'team_steps.js'); m.showTeamStep('start'); return true; })()`);
        await waitFor(`!!document.querySelector('#team-start-host .settings-group-pick')`, 'step 3 drawn', 8000);
        await new Promise(r => setTimeout(r, 500)); // sleep-ok: the step draws
        const a = await ev(`(() => { const nav = document.getElementById('team-step-nav'), r = nav.getBoundingClientRect(), lh = parseFloat(getComputedStyle(nav).lineHeight) || 20;
            const pick = document.querySelector('#team-start-host .settings-group-pick'), lab = pick && pick.querySelector('.settings-group-pick-label'), sel = pick && pick.querySelector('select');
            return { text: nav.textContent.replace(/\\s+/g, ' ').trim(), lines: Math.round(r.height / lh), inside: r.left >= 0 && r.right <= innerWidth, pickLabel: lab && getComputedStyle(lab).display !== 'none' ? lab.textContent.trim() : null, options: sel ? [...sel.options].map(o => o.textContent.trim()) : [],
                sub: (document.getElementById('team-stage-sub') || {}).className, title: document.getElementById('team-title-name').textContent.trim() }; })()`);
        if (process.env.CORAL_SCREENSHOT_DIR) { fs.mkdirSync(process.env.CORAL_SCREENSHOT_DIR, { recursive: true }); fs.writeFileSync(process.env.CORAL_SCREENSHOT_DIR + '/team-step3-390.png', Buffer.from((await Page.captureScreenshot({ format: 'png' })).data, 'base64')); }
        assert.match(a.text, /^✓ Name & folder\s*›\s*✓ Members\s*›\s*Launch options$/, `the step line has names, ticks and no numbers: ${a.text}`);
        assert.ok(a.lines <= 2 && a.inside, `the step line is at most two lines and inside the screen: ${JSON.stringify(a)}`);
        assert.equal(a.title, '/ demo-team', `the team's name is beside the title: ${a.title}`);
        assert.ok(/sr-only/.test(a.sub), `the step words under the title are for a screen reader only: ${a.sub}`);
        assert.equal(a.pickLabel, 'Team options', `step 3's picker says what it is: ${a.pickLabel}`);
        assert.deepEqual(a.options, ['First task', 'How agents work', 'Check on agents', 'Share with other teams', 'Reusable instructions', 'Workers'], `the picker lists Start, then Workflow, Health check, Messaging, Skills and Workers: ${JSON.stringify(a.options)}`);
        await ev(`window.hideLaunchModal(); true`);
        console.log('PASS new team on a phone: the step line, the picker label and its sections');
    } finally { await client.close(); }
})().catch(e => { console.error(e); process.exitCode = 1; });
