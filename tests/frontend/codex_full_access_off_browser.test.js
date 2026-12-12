// Full access turned off on this computer (task #26137): a Codex agent that Coral started as Approve for me because the computer's Codex requirements forbid Full access (the row's
// codex_full_access_off) shows one quiet chip, "Mode: Approve for me", whose title says why. Not a warning and not a button (Use Full access cannot help there), at 1280 in the chat bar
// and at 390 in the phone Options sheet. A Codex row without the key (the server sets it on Codex rows only), and a Claude agent, show none. Drives Chrome over CDP through agent_view_harness.js against the isolated dev server.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;
const { coralReady } = require('./helpers/wait');

const NOTE = 'Full access is turned off on this computer, so Codex approves its own commands (Approve for me).';
const OFF = { key: 'Mode: ', text: 'Approve for me', title: NOTE, policy: true }; // the row key as the server sends it

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        await Page.navigate({ url: BASE }); await Page.loadEventFired(); await install();
        await coralReady(ev, 'startup', 'liveList', 'settings');
        await ev(`(() => { window.__rows = {}; const orig = window.__m.entry.bind(window.__m); window.__m.entry = a => ({ ...orig(a), ...(window.__rows[a.session_id] || {}) }); return true; })()`);
        const rowsSet = (sid, extra) => ev(`window.__rows[${JSON.stringify(sid)}] = ${JSON.stringify(extra)}; true`);
        const add = (name, type) => ev(`window.__m.add(${JSON.stringify(name)}, 'A', 3, { sleeping: false, agent_type: ${JSON.stringify(type)} }); true`);
        const pick = (name, type, sid) => ev(`window.selectLiveSession(${JSON.stringify(name)}, ${JSON.stringify(type)}, ${JSON.stringify(sid)}, 'local'); true`);
        const chip = () => ev(`(() => { const w = document.getElementById('codex-mode-wrap'), c = document.getElementById('codex-mode-chip'); return { hidden: w.hidden, key: document.getElementById('codex-mode-key').textContent, text: document.getElementById('codex-mode-text').textContent, title: c.title, warn: c.dataset.warn || '', tag: c.tagName, label: c.getAttribute('aria-label'), keepHidden: document.getElementById('codex-keep-wrap').hidden }; })()`);

        console.log('1280: the quiet chip on a Codex agent started as Approve for me');
        await Emulation.setDeviceMetricsOverride({ width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
        await rowsSet('cx-off-id', { codex_full_access_off: OFF, codex_live_mode: { approval: 'on-request', sandbox: 'workspace-write', label: 'Workspace write, asks when needed' }, codex_relaunch_narrows: null });
        await add('cx-off', 'codex'); await pick('cx-off', 'codex', 'cx-off-id');
        await waitFor(`!document.getElementById('codex-mode-wrap').hidden`, 'the Approve for me chip');
        const c = await chip();
        assert.equal(c.key + c.text, 'Mode: Approve for me');
        assert.equal(c.title, NOTE, 'the title says why, in the words the task gives');
        assert.equal(c.warn, '', 'quiet: not a warning');
        assert.equal(c.tag, 'SPAN', 'a display, not a button');
        assert.equal(c.keepHidden, true, 'no Use Full access: it cannot be had on this computer');
        assert.match(c.label, /^Mode: Approve for me$/);

        console.log('No chip without the key, and none on a Claude agent');
        await rowsSet('cx-on-id', { codex_full_access_off: null, codex_live_mode: { approval: 'never', sandbox: 'danger-full-access', label: 'Full access' }, codex_relaunch_narrows: null });
        await add('cx-on', 'codex'); await pick('cx-on', 'codex', 'cx-on-id');
        await waitFor(`!document.getElementById('model-chip-bar').hidden && document.getElementById('codex-mode-wrap').hidden`, 'no chip when Full access is allowed');
                await add('cl-off', 'claude'); await pick('cl-off', 'claude', 'cl-off-id');
        await waitFor(`!document.getElementById('model-chip-bar').hidden && document.getElementById('codex-mode-wrap').hidden`, 'no Codex chip on a Claude agent');

        console.log('390: the phone Options sheet has the same line');
        await Emulation.setDeviceMetricsOverride({ width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
        await pick('cx-off', 'codex', 'cx-off-id');
        await ev(`document.getElementById('options-chip').click(); true`);
        await waitFor(`!!document.querySelector('#options-chip-menu .options-sheet-mode-note')`, 'the line in the phone sheet');
        const line = await ev(`(() => { const n = document.querySelector('#options-chip-menu .options-sheet-mode-note'); return { text: n.textContent, title: n.title, warn: n.dataset.warn || '', use: !!document.querySelector('#options-chip-menu [data-on-click="agent-keep-full-access"]') }; })()`);
        assert.deepEqual(line, { text: 'Mode: Approve for me', title: NOTE, warn: '', use: false });
        await Emulation.clearDeviceMetricsOverride();
        console.log('PASS codex full access off');
    } finally { await client.close(); }
})().catch(e => { console.error(e); process.exit(1); });
