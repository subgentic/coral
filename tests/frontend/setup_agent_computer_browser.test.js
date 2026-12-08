// Task #24929: on a Hub, New agent's set-up gate, the set-up dialog's checks and its Save path are for the computer the agent is for, and each computer's answer is its own:
// one asked in the last 20 s on another computer is never used. Two computers: this Coral (none installed, or Claude) and box-b, answered by the test at /api/remote/box-b/.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const { coralReady } = require('./helpers/wait');
const { install: installTeam, stubModels } = require('./helpers/new_team');
const BASE = require('./test_base').BASE;
const NONE = { claude: false, codex: false, agy: false };
(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        await Emulation.setDeviceMetricsOverride({ width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
        await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev); await installTeam(ev); await stubModels(ev);
        // cli-check answers from window.__ready[computer]; each check is kept as computer:type:source, each settings write as computer:body.
        await ev(`(() => { const real = window.fetch; window.__ready = { local: ${JSON.stringify(NONE)}, 'box-b': { ...${JSON.stringify(NONE)}, claude: true } }; window.__checks = []; window.__puts = [];
            window.fetch = (u, o = {}) => { const url = new URL(String(u), location.href), m = /^\\/api\\/remote\\/([^/]+)(\\/.*)$/.exec(url.pathname), box = m ? decodeURIComponent(m[1]) : 'local', p = m ? m[2] : url.pathname;
                if (p === '/api/system/cli-check') { const t = url.searchParams.get('type') || 'claude', ok = !!(window.__ready[box] || {})[t]; window.__checks.push(box + ':' + t + ':' + (url.searchParams.get('source') || 'plain')); return Promise.resolve(Response.json({ agent_type: t, found: ok, status: ok ? 'ok' : 'missing' })); }
                if (p === '/api/settings' && o.method === 'PUT') { window.__puts.push(box + ':' + o.body); return Promise.resolve(Response.json({ ok: true })); }
                if (m) return Promise.resolve(Response.json({}));
                if (p === '/api/board/projects') return Promise.resolve(Response.json([]));
                return real(u, o); };
            window.T.state.hub = true; window.T.state.servers = [{ id: 'box-b', label: 'Box B', online: true, status: 'online', access_mode: 'launch', local_mode: 'launch' }]; window.T.state.liveSessions = []; return true; })()`);
        const setup = `import((window.__coralStatic || '/static/') + 'setup_agent.js')`;
        const newAgentOn = box => ev(`window.showLaunchModal(${JSON.stringify(box)}, true); window._selectLaunchType('agent'); true`); // the computer's own New agent: the dialog is for that computer

        // 1. This Coral was just asked and has none; box-b has Claude. New agent for box-b asks box-b, finds Claude, and opens the form, not the set-up dialog.
        await ev(`${setup}.then(m => m.readyProviders(true, 'local')).then(() => { window.__checks = []; return true; })`);
        await newAgentOn('box-b');
        await waitFor(`window.__checks.filter(c => c.startsWith('box-b:')).length >= 6`, 'New agent for box-b asks box-b');
        await waitFor(`window.T.state.cliReady?.['box-b']?.ready.claude === true`, 'box-b readiness answer published before the gate decides');
        assert.equal(await ev(`!!document.getElementById('setup-agent-modal')`), false, 'box-b has Claude: no set-up dialog, whatever this Coral answered');
        assert.equal(await ev(`getComputedStyle(document.getElementById('launch-modal')).display`), 'flex', 'the New agent form is open');
        await ev(`window.hideLaunchModal(); true`);

        // 2. box-b was just asked and has none; this Coral was asked after it and has Claude. New agent for box-b opens the dialog for box-b at once.
        await ev(`window.__ready['box-b'] = ${JSON.stringify(NONE)}; window.__ready.local = { ...${JSON.stringify(NONE)}, claude: true }; ${setup}.then(async m => { await m.readyProviders(true, 'box-b'); await m.readyProviders(true, 'local'); return true; })`);
        await newAgentOn('box-b');
        await waitFor(`!!document.getElementById('setup-agent-modal') && [...document.querySelectorAll('#setup-agent-modal .setup-agent-status')].every(s => s.textContent === 'Not installed')`, 'box-b has none: the set-up dialog, with box-b\'s answer, though this Coral has Claude');
        // Check again asks box-b, as a re-check.
        await ev(`window.__checks = []; [...document.querySelectorAll('#setup-agent-modal .modal-actions button')].find(b => b.textContent === 'Check again').click(); true`);
        await waitFor(`window.__checks.length >= 6 && !document.querySelector('#setup-agent-modal .modal-actions button:disabled')`, 'Check again answered');
        assert.deepEqual([...new Set(await ev(`window.__checks.map(c => c.replace(/:[^:]+:/, ':'))`))], ['box-b:cli_recheck'], 'Check again asks box-b, as a re-check: ' + JSON.stringify(await ev(`window.__checks`)));
        // Save path saves it on box-b, and this Coral's own settings are not changed.
        await ev(`document.querySelector('#setup-agent-modal .setup-agent-top button').click(); true`);
        const before = await ev(`window.T.state.settings.cli_path_claude || ''`);
        await ev(`(() => { const box = document.querySelector('#setup-agent-modal .setup-agent-path'), i = box.querySelector('input'); i.value = '/opt/box-b/claude'; box.querySelector('button').click(); return true; })()`);
        await waitFor(`document.querySelector('#setup-agent-modal .setup-agent-path-note').textContent === 'Saved.'`, 'the path is saved');
        assert.deepEqual(await ev(`window.__puts`), ['box-b:' + JSON.stringify({ cli_path_claude: '/opt/box-b/claude' })], 'saved on box-b');
        assert.equal(await ev(`window.T.state.settings.cli_path_claude || ''`), before, 'this Coral\'s own setting is unchanged');
        await ev(`[...document.querySelectorAll('#setup-agent-modal .modal-actions button')].find(b => b.textContent === 'Not now').click(); window.hideLaunchModal(); true`);
        console.log('PASS set-up gate and dialog follow the chosen computer');
    } finally { try { await ev(`window.T.state.hub = false; true`); } catch (e) {} await client.close(); }
})().catch(e => { console.error(e); process.exit(1); });
