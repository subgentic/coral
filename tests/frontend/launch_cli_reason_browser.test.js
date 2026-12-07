// Launch's reason when two things block it (task #24819, cli_first_run flaked in the v2.1.30 gate): a missing CLI and a failing setup check (launch_where.js) both set data-blocks-launch,
// and which one the button named depended on which was drawn first. The CLI's own line under the provider is the reason, whatever the order, and no two blockers share an id.
// The setup check's section is put ahead of the slot the way a run that drew it first has it (cdp-gate 47718615335: blockers launch-cli-warning, then the in-slot line with no id).
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;
const { coralReady } = require('./helpers/wait');

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        await Emulation.setDeviceMetricsOverride({ width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
        await Page.navigate({ url: BASE }); await Page.loadEventFired(); await install();
        await coralReady(ev, 'startup', 'liveList', 'settings');
        await ev(`(() => { const real = window.fetch; const json = (b, status = 200) => Promise.resolve(new Response(JSON.stringify(b), { status, headers: { 'content-type': 'application/json' } }));
            window.fetch = (u, o = {}) => { const p = new URL(String(u), location.href);
                if (p.pathname === '/api/system/cli-check') return p.searchParams.get('type') !== 'claude' ? json({ status: 'unknown' }) : json({ found: false, status: 'missing', agent_type: 'claude', install_url: 'https://code.claude.com/docs', install_command: 'npm install -g @anthropic-ai/claude-code' });
                if (p.pathname === '/api/board/projects') return json([]);
                return real(u, o); };
            return true; })()`);
        await ev(`(async () => { await window.showLaunchModal(); window._selectLaunchType('agent'); { const d = document.getElementById('launch-dir'); if (!d.value) d.value = '/tmp'; window._launchStage('agent'); } return true; })()`);
        await waitFor(`(() => { const w = document.querySelector('#launch-cli-slot [data-blocks-launch]'); return !!w && /claude CLI was not found/.test(w.textContent); })()`, 'the missing CLI on step 3', 8000);
        // the setup check's blocker, first in the page
        await ev(`(() => { const sec = document.createElement('div'); sec.className = 'launch-where-sec launch-where-check'; sec.setAttribute('data-blocks-launch', ''); sec.textContent = 'Setup check: something is not ready'; document.getElementById('launch-step-agent').prepend(sec); sec.dispatchEvent(new CustomEvent('cli-blocks-launch', { bubbles: true })); return true; })()`);
        const s = await ev(`(() => { const go = document.getElementById('launch-agent-go'), line = document.querySelector('#launch-cli-slot [data-blocks-launch]'), all = [...document.querySelectorAll('#launch-step-agent [data-blocks-launch]')];
            return { disabled: go.disabled, describedBy: go.getAttribute('aria-describedby'), lineId: line.id, ids: all.map(x => x.id), unique: new Set(all.map(x => x.id)).size === all.length, inSlot: !!go.getAttribute('aria-describedby') && document.getElementById(go.getAttribute('aria-describedby')) === line }; })()`); // the element the id names, as a screen reader finds it
        assert.equal(s.disabled, true, 'Launch is off: ' + JSON.stringify(s));
        assert.ok(s.lineId && s.inSlot, 'the CLI line is the button\'s reason: ' + JSON.stringify(s));
        assert.ok(s.unique, 'the blockers have an id each: ' + JSON.stringify(s));
        console.log('launch_cli_reason_browser: ok');
    } finally { await client.close(); }
})().catch(e => { console.error(e); process.exit(1); });
