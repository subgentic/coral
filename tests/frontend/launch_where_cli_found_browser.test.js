// Task #24850 (cli_first_run flaked: "Launch is back once the CLI is found" timed out). The Setup check under the folder reads the CLI once, when it draws, and its "not installed" line
// blocks Launch. When Check again then found the CLI, the line under the folder went and Launch did not come back if the Setup check had read the CLI before: it never looked again.
// Here the Setup check's own CLI read is held until the CLI has been found, so the old read lands last (what a slow machine does by itself).
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;
const { coralReady } = require('./helpers/wait');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
// A folder that exists on the machine the server runs on: '/tmp' is no folder on Windows, where the Setup check then says the computer did not answer and draws no check at all (Windows CI, #25203).
const DIR = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'where-found-'))), D = JSON.stringify(DIR);

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        await Emulation.setDeviceMetricsOverride({ width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
        await Page.navigate({ url: BASE }); await Page.loadEventFired(); await install();
        await coralReady(ev, 'startup', 'liveList', 'settings');
        await ev(`(() => { window.__found = false; window.__held = []; window.__hold = false;
            const real = window.fetch; const json = (b, status = 200) => Promise.resolve(new Response(JSON.stringify(b), { status, headers: { 'content-type': 'application/json' } }));
            window.fetch = (u, o = {}) => { const p = new URL(String(u), location.href);
                if (p.pathname === '/api/system/cli-check') {
                    if (p.searchParams.get('type') !== 'claude') return json({ status: 'unknown' });
                    const body = window.__found ? { found: true, version: '1', status: 'available', signed_in: true } : { found: false, status: 'missing', install_command: 'npm install -g @anthropic-ai/claude-code', install_url: 'https://code.claude.com/docs/en/overview' }; // the answer is the CLI as it is when asked
                    if (p.searchParams.get('signin') && window.__hold) return new Promise(r => window.__held.push(() => r(json(body))));
                    return json(body); }
                if (p.pathname === '/api/board/projects') return json([]);
                return real(u, o); };
            return true; })()`);
        await ev(`(async () => { await window.showLaunchModal(); window._selectLaunchType('agent'); { const d = document.getElementById('launch-dir'); if (!d.value) d.value = ${D}; window._launchStage('agent'); } return true; })()`);
        await waitFor(`/claude CLI was not found/.test(document.getElementById('launch-cli-slot')?.textContent || '')`, 'the missing CLI on step 3', 8000);

        // the Setup check asks about the CLI while it is missing, and its answer is held
        await ev(`window.__hold = true; { const d = document.getElementById('launch-dir'); d.value = ${D}; d.dispatchEvent(new Event('input', { bubbles: true })); } true`);
        await waitFor(`window.__held.length > 0`, 'the Setup check asks about the CLI', 8000);

        // the CLI is found through Check again
        await ev(`window.__found = true; document.querySelector('#launch-cli-slot .acf-cli-warning button').click(); true`);
        await waitFor(`!document.getElementById('launch-agent-go').disabled`, 'Launch is on once Check again finds the CLI', 8000);

        // the old answer (missing) lands now
        await ev(`window.__hold = false; window.__held.splice(0).forEach(f => f()); true`);
        await waitFor(`(() => { const s = document.querySelector('#launch-step-agent .launch-where-check'); return !!s && /installed and signed in|Claude is installed/.test(s.textContent); })()`, 'the Setup check follows the CLI that was found (it reads it again)', 8000);
        assert.equal(await ev(`document.getElementById('launch-agent-go').disabled`), false, 'Launch stays on: the Setup check does not hold a missing CLI the person has fixed');
        assert.equal(await ev(`!!document.querySelector('#launch-step-agent [data-blocks-launch]')`), false, 'nothing in the step blocks the launch');
        console.log('PASS the Setup check follows Check again');
    } finally { await client.close(); fs.rmSync(DIR, { recursive: true, force: true }); }
})().catch(e => { console.error(e); process.exit(1); });
