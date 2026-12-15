// #26757: idle Inbox refreshes reapply the same Team filter about twice a second.
// Measure the text node itself, then verify the picker still follows real changes.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const { coralReady } = require('./helpers/wait');
const { BASE } = require('./test_base');

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    try {
        await Page.enable();
        await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        await Emulation.setDeviceMetricsOverride({ width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
        await Page.navigate({ url: BASE + '/' });
        await Page.loadEventFired();
        await install();
        await coralReady(ev);
        await ev("window.switchNavTab('hub-inbox'); true");
        await waitFor("!!document.querySelector('#inbox-needs-team + .team-picker-trigger .team-picker-trigger-text')", 'Needs you team picker', 10000);
        const result = await ev(`(async () => {
            const select = document.getElementById('inbox-needs-team');
            const label = select.nextElementSibling.querySelector('.team-picker-trigger-text');
            const original = label.firstChild;
            let changes = 0, updates = 0;
            const observer = new MutationObserver(records => { changes += records.length; });
            observer.observe(label, { childList: true, characterData: true, subtree: true });
            // list_bar.set writes the filter value even when the live update changed another field.
            const timer = setInterval(() => { select.value = select.value; updates++; }, 500);
            await new Promise(resolve => setTimeout(resolve, 40000)); // sleep-ok: measure the full 40 s idle window from the release walk (#26757)
            clearInterval(timer);
            observer.disconnect();
            const same = label.isConnected && original === label.firstChild;
            const option = new Option('Harbor', 'team-26757');
            select.add(option);
            select.value = option.value;
            const picked = label.textContent;
            option.textContent = 'Harbor renamed';
            await Promise.resolve();
            return { changes, updates, same, picked, renamed: label.textContent };
        })()`);
        console.log('MEASURE idle picker', result);
        assert.ok(result.updates > 0);
        assert.equal(result.changes, 0, 'unchanged Team label has no mutations in 40 seconds');
        assert.ok(result.same, 'the original label text stays in the page');
        assert.equal(result.picked, 'Harbor');
        assert.equal(result.renamed, 'Harbor renamed');
    } finally { await client.close(); }
})().catch(err => { console.error(err); process.exitCode = 1; });
