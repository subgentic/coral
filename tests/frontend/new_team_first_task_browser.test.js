// New team step 3 (task #22821, walk fix 1): the first-task box opens EMPTY, with a grey example as its placeholder, and Launch team is off until it has words. A link under the box, "Teach me Coral instead",
// writes the Getting started tutorial into it. At 1280 and 390, with the box's words, Launch team's state and the link read back; a person who clicks Launch without reading no longer gets a tutorial team.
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
    const state = () => ev(`(() => { const box = document.getElementById('team-goal'), go = document.getElementById('launch-team-go'), link = document.querySelector('.team-teach-link'), lb = link && link.getBoundingClientRect(), bb = box && box.getBoundingClientRect();
        return { value: box ? box.value : null, placeholder: box ? box.placeholder : null, disabled: go ? go.disabled : null, goShown: !!go && go.getClientRects().length > 0, link: link ? link.textContent : null, linkShown: !!link && lb.width > 0 && lb.height > 0, linkBelow: !!link && lb.top >= bb.bottom - 1, linkIn: !!link && lb.right <= innerWidth && lb.left >= 0, reason: (document.getElementById('team-recap') || {}).textContent || '' }; })()`);
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        for (const [w, h, mobile] of [[1280, 800, false], [390, 844, true]]) {
            const at = `${w} px: `;
            await Emulation.setDeviceMetricsOverride({ width: w, height: h, deviceScaleFactor: 1, mobile }); await Emulation.setTouchEmulationEnabled({ enabled: mobile });
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev); await installNT(ev);
            await stubModels(ev); await openNewTeam(ev, waitFor);
            await t.to(3, { task: '' });
            await waitFor(`!!document.querySelector('.team-teach-link')`, `${at}the Teach me Coral instead link is drawn`, 8000);
            let s = await state();
            assert.equal(s.value, '', at + 'the first-task box opens empty: ' + JSON.stringify(s));
            assert.equal(s.placeholder, 'e.g. Build a small invoice calculator with tests and a README', at + 'its grey placeholder is the example project');
            assert.equal(s.disabled, true, at + 'Launch team is off while the box is empty: ' + JSON.stringify(s));
            assert.ok(s.goShown && /first|work on/i.test(s.reason) && s.link === 'Teach me Coral instead' && s.linkShown && s.linkBelow && s.linkIn, at + 'Launch team says why it is off and the link sits under the box: ' + JSON.stringify(s));
            await waitFor(`getComputedStyle(document.querySelector('.team-teach-link')).textDecorationLine === 'underline'`, at + 'the link style loads', 4000);
            const look = await ev(`(() => { const l = document.querySelector('.team-teach-link'), r = l.getBoundingClientRect(), c = getComputedStyle(l), b = document.getElementById('team-goal').getBoundingClientRect(); return { w: r.width, h: r.height, boxW: b.width, bg: c.backgroundColor, border: c.borderTopWidth, ul: c.textDecorationLine }; })()`);
            assert.ok(look.w < look.boxW * 0.6 && look.h >= 20 && look.bg === 'rgba(0, 0, 0, 0)' && look.border === '0px' && look.ul === 'underline', at + 'Teach me Coral instead is a small link, not a full-width grey button: ' + JSON.stringify(look));
            await shot(`new-team-first-task-empty-${w}`);
            // words in the box turn Launch team on; spaces alone do not
            await ev(`(() => { const b = document.getElementById('team-goal'); b.value = '   '; b.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
            assert.equal((await state()).disabled, true, at + 'spaces alone keep Launch team off');
            await ev(`(() => { const b = document.getElementById('team-goal'); b.value = 'Ship the invoice calculator'; b.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
            await waitFor(`!document.getElementById('launch-team-go').disabled`, `${at}Launch team is on once the box has words`, 4000);
            await ev(`(() => { const b = document.getElementById('team-goal'); b.value = ''; b.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
            await waitFor(`document.getElementById('launch-team-go').disabled`, `${at}and off again when it is cleared`, 4000);
            // the link writes today's tutorial and turns Launch team on
            await ev(`document.querySelector('.team-teach-link').click(); true`);
            await waitFor(`document.getElementById('team-goal').value.length > 20 && !document.getElementById('launch-team-go').disabled`, `${at}the link fills the tutorial and Launch team is on`, 8000);
            s = await state();
            assert.match(s.value, /teaching me how to use Coral and how to work with an agent team/, at + 'the tutorial prompt: ' + s.value.slice(0, 80));
            await shot(`new-team-first-task-tutorial-${w}`);
            console.log(`PASS ${at}empty box, grey example, Launch off until words, the link fills the tutorial`);
        }
    } finally { await client.close(); }
})().catch(e => { console.error(e); process.exitCode = 1; });
