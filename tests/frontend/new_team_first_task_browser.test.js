// New team step 3 (task #22821, changed by task #24302): the first-task box opens EMPTY, with a grey example as its placeholder, and Launch team is ON without words: the Orchestrator introduces itself, so there is no "Teach me Coral
// instead" link. At 1280 and 390, the box, Launch team's state and the missing link are read back.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { connect } = require('./agent_view_harness');
const { install: installNT, T, openNewTeam, stubModels } = require('./helpers/new_team');
const BASE = require('./test_base').BASE;
const { coralReady } = require('./helpers/wait');

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const t = T(ev, waitFor);
    const shot = async n => { const d = process.env.CORAL_SCREENSHOT_DIR; if (!d) return; fs.mkdirSync(d, { recursive: true }); fs.writeFileSync(`${d}/${n}.png`, Buffer.from((await Page.captureScreenshot({ format: 'png' })).data, 'base64')); };
    const state = () => ev(`(() => { const box = document.getElementById('team-goal'), go = document.getElementById('launch-team-go');
        return { value: box ? box.value : null, placeholder: box ? box.placeholder : null, disabled: go ? go.disabled : null, goShown: !!go && go.getClientRects().length > 0, link: !!document.querySelector('.team-teach-link'), reason: (document.getElementById('team-recap') || {}).textContent || '' }; })()`);
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        for (const [w, h, mobile] of [[1280, 800, false], [390, 844, true]]) {
            const at = `${w} px: `;
            await Emulation.setDeviceMetricsOverride({ width: w, height: h, deviceScaleFactor: 1, mobile }); await Emulation.setTouchEmulationEnabled({ enabled: mobile });
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev); await installNT(ev);
            await stubModels(ev); await openNewTeam(ev, waitFor);
            await t.to(3, { task: '' });
            await waitFor(`!!document.getElementById('team-goal') && document.getElementById('team-goal').getClientRects().length > 0`, `${at}the first-task box is drawn`, 8000);
            const s = await state();
            assert.equal(s.value, '', at + 'the first-task box opens empty: ' + JSON.stringify(s));
            assert.equal(s.placeholder, 'e.g. Build a small invoice calculator with tests and a README', at + 'its grey placeholder is the example project');
            assert.ok(s.goShown && s.disabled === false, at + 'Launch team is on with the box empty: ' + JSON.stringify(s));
            assert.equal(s.link, false, at + 'there is no Teach me Coral instead link: an empty box does that job');
            await shot(`new-team-first-task-empty-${w}`);
            console.log(`PASS ${at}empty box, grey example, Launch on, no tutorial link`);
        }
    } finally { await client.close(); }
})().catch(e => { console.error(e); process.exitCode = 1; });
