// #23842: the one provider this computer has, found, reads as a status ("✓Claude: ready (detected)") and not as a button: no box, no pointer, not a radio in the tab order, role status, and (#23854) no 'Installed' label repeating it in the panel. With several providers the strip stays a choice and the panel keeps its status. 1280 and 390 px.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { coralReady } = require('./helpers/wait');
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;
const { install: installNA, stubModels, stubCliChecks } = require('./helpers/new_agent');

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const problems = [];
    const check = (ok, what) => { if (!ok) problems.push(what); };
    const open = async (w, h, mobile, missing) => {
        await Emulation.setDeviceMetricsOverride({ width: w, height: h, deviceScaleFactor: 1, mobile }); await Emulation.setTouchEmulationEnabled({ enabled: mobile });
        await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev); await installNA(ev);
        await stubModels(ev); await stubCliChecks(ev, missing, [], []);
        await ev(`(async () => { await window.showLaunchModal(); const c = document.querySelector('#launch-step-chooser [data-arg="agent"]'); if (c && c.getClientRects().length) c.click(); return true; })()`);
        await waitFor(`!!document.getElementById('launch-dir') && document.getElementById('launch-dir').getClientRects().length > 0`, 'the folder step', 8000);
        await ev(`(() => { const i = document.getElementById('launch-dir'); if (!i.value) { i.value = '/tmp'; i.dispatchEvent(new Event('input', { bubbles: true })); } document.getElementById('launch-agent-next').click(); document.getElementById('launch-agent-next').click(); return true; })()`);
        await waitFor(`document.getElementById('launch-agent-pick') && document.getElementById('launch-agent-pick').dataset.probed === '1'`, 'the cards', 10000)
        await waitFor(`document.getElementById('launch-agent-pick').getClientRects().length > 0`, 'the model step is on screen', 6000);
    };
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        for (const [w, h, mobile] of [[1280, 900, false], [390, 844, true]]) {
            const tag = `${w}px`;
            await open(w, h, mobile, ['codex', 'agy', 'pi', 'opencode', 'hermes']); // only Claude is found
            await waitFor(`!!document.querySelector('#launch-agent-pick .provider-card-head.is-sole-ready')`, `${tag}: the lone ready provider is drawn as a status`, 6000);
            const d = await ev(`(() => { const h = document.querySelector('#launch-agent-pick .provider-card-head.is-sole-ready'), cs = getComputedStyle(h), r = h.querySelector('input'); const box = h.getBoundingClientRect(); return { text: [...h.childNodes].filter(n => n.nodeType === 3 || getComputedStyle(n).display !== 'none').map(n => n.textContent).join('').replace(/\\s+/g, ' ').trim(), role: h.getAttribute('role'), cursor: cs.cursor, events: cs.pointerEvents, bg: cs.backgroundColor, border: cs.borderTopWidth, radioHidden: r.hidden, radioChecked: r.checked, value: document.querySelector('#launch-step-agent .acf-agent-type').value, h: Math.round(box.height), side: document.documentElement.scrollWidth > innerWidth }; })()`);
            check(d.text === '✓Claude: ready (detected)', `${tag}: the words: ${JSON.stringify(d.text)}`);
            check(d.role === 'status', `${tag}: role status: ${d.role}`);
            check(d.cursor === 'default' && d.events === 'none', `${tag}: no pointer, no click: ${d.cursor} ${d.events}`);
            check(d.bg === 'rgba(0, 0, 0, 0)' && d.border === '0px', `${tag}: no fill, no border: ${d.bg} ${d.border}`);
            check(d.radioHidden && d.radioChecked && d.value === 'claude', `${tag}: the form still has Claude: ${JSON.stringify([d.radioHidden, d.radioChecked, d.value])}`);
            check(!d.side, `${tag}: nothing scrolls sideways`);
            // #23854: the panel under it does not repeat the status with an 'Installed' label
            const lbl = await ev(`[...document.querySelectorAll('#launch-agent-pick .provider-card-body:not([hidden]) .provider-body-status')].filter(e => e.getClientRects().length > 0).map(e => e.textContent)`);
            check(lbl.length === 0, `${tag}: no Installed label under the ready status: ${JSON.stringify(lbl)}`);
            if (process.env.CORAL_SCREENSHOT_DIR) { fs.mkdirSync(process.env.CORAL_SCREENSHOT_DIR, { recursive: true }); fs.writeFileSync(`${process.env.CORAL_SCREENSHOT_DIR}/ready_${w}.png`, Buffer.from((await Page.captureScreenshot({ format: 'png' })).data, 'base64')); }
            // several found: still a choice
            await open(w, h, mobile, ['agy']);
            const m = await ev(`({ sole: !!document.querySelector('#launch-agent-pick .is-sole-ready'), radios: document.querySelectorAll('#launch-agent-pick .provider-strip input[type=radio]:not([hidden])').length, status: [...document.querySelectorAll('#launch-agent-pick .provider-card-body:not([hidden]) .provider-body-status')].filter(e => e.getClientRects().length > 0).map(e => e.textContent) })`);
            check(!m.sole && m.radios >= 2, `${tag}: with several providers the strip is still a choice: ${JSON.stringify(m)}`);
            check(m.status.length === 1 && /^Installed/.test(m.status[0]), `${tag}: with several providers the open panel still names its status: ${JSON.stringify(m.status)}`);
        }
    } finally { await client.close(); }
    assert.deepEqual(problems, [], 'ready provider status:\n  ' + problems.join('\n  '));
    console.log('PASS a lone detected provider reads as a status (check, Claude: ready (detected)), not a button, with no Installed label under it; several providers stay a choice; 1280 and 390');
})().catch(e => { console.error(e); process.exit(1); });
