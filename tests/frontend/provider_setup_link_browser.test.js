// #23841: "Set up another provider" in the New agent dialog opens Settings > Providers (it opened Defaults), the section drawn and focused, at 1280 and 390 px. The real Settings dialog opens; nothing is stubbed there.
const assert = require('node:assert/strict');
const { coralReady } = require('./helpers/wait');
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;
const { install: installNA, stubModels, stubCliChecks } = require('./helpers/new_agent');
const fs = require('node:fs');

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const problems = [];
    const check = (ok, what) => { if (!ok) problems.push(what); };
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        for (const [w, h, mobile] of [[1280, 900, false], [390, 844, true]]) {
            const tag = `${w}px`;
            await Emulation.setDeviceMetricsOverride({ width: w, height: h, deviceScaleFactor: 1, mobile }); await Emulation.setTouchEmulationEnabled({ enabled: mobile });
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev); await installNA(ev);
            await stubModels(ev); await stubCliChecks(ev, ['agy'], [], []);
            await ev(`(async () => { await window.showLaunchModal(); const c = document.querySelector('#launch-step-chooser [data-arg="agent"]'); if (c && c.getClientRects().length) c.click(); return true; })()`);
            await waitFor(`!!document.getElementById('launch-dir') && document.getElementById('launch-dir').getClientRects().length > 0`, 'the folder step', 8000);
            await ev(`(() => { const i = document.getElementById('launch-dir'); if (!i.value) { i.value = '/tmp'; i.dispatchEvent(new Event('input', { bubbles: true })); } document.getElementById('launch-agent-next').click(); document.getElementById('launch-agent-next').click(); return true; })()`);
            await waitFor(`document.getElementById('launch-agent-pick') && document.getElementById('launch-agent-pick').dataset.probed === '1'`, 'the cards', 10000)
            await waitFor(`document.getElementById('launch-agent-pick').getClientRects().length > 0`, 'the model step is on screen', 6000);
            await waitFor(`[...document.querySelectorAll('#launch-agent-pick button')].some(b => /^Set up another provider$/.test(b.textContent))`, 'the link');
            await ev(`[...document.querySelectorAll('#launch-agent-pick button')].find(b => /^Set up another provider$/.test(b.textContent)).click(); true`);
            await waitFor(`getComputedStyle(document.getElementById('settings-modal')).display !== 'none' && document.getElementById('settings-pane-providers') && !document.getElementById('settings-pane-providers').hidden`, `${tag}: Settings opens on Providers`, 8000);
            await waitFor(`document.activeElement === document.getElementById('settings-pane-providers')`, `${tag}: focus is on the Providers section`, 4000);
            const d = await ev(`(() => { const p = document.getElementById('settings-pane-providers'), r = p.getBoundingClientRect(), m = document.getElementById('settings-modal').getBoundingClientRect(); const shown = [...document.querySelectorAll('#settings-modal .settings-pane')].filter(x => !x.hidden).map(x => x.dataset.group); return { shown, tab: document.getElementById('settings-tab-providers')?.getAttribute('aria-selected'), inView: r.top < m.bottom && r.bottom > m.top, title: p.querySelector('.settings-pane-title')?.textContent }; })()`);
            check(d.shown.join() === 'providers', `${tag}: only Providers is shown: ${JSON.stringify(d.shown)}`);
            check(d.inView, `${tag}: the section is on screen`);
            if (!mobile) check(d.tab === 'true', `${tag}: the Providers tab is selected`);
            if (process.env.CORAL_SCREENSHOT_DIR) { fs.mkdirSync(process.env.CORAL_SCREENSHOT_DIR, { recursive: true }); fs.writeFileSync(`${process.env.CORAL_SCREENSHOT_DIR}/set_up_provider_${w}.png`, Buffer.from((await Page.captureScreenshot({ format: 'png' })).data, 'base64')); }
        }
    } finally { await client.close(); }
    assert.deepEqual(problems, [], 'Set up another provider:\n  ' + problems.join('\n  '));
    console.log('PASS Set up another provider opens Settings > Providers, shown and focused, 1280 and 390');
})().catch(e => { console.error(e); process.exit(1); });
