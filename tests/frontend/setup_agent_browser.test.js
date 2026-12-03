// #18752: with none of Claude, Codex or Antigravity installed, a new install's Inbox starts with a "Get set up" row, and New agent / New team open the same set-up dialog instead of the launch form. One ready: no row, no dialog.
// #22094: welcome items are ledger rows (article.nl-row, title .nl-title, actions .nl-actions) in the folded 'Not tied to a goal' group, opened here; every assertion kept.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const { coralReady } = require('./helpers/wait');
const { install: installTeam, stubModels } = require('./helpers/new_team');
const BASE = require('./test_base').BASE;
(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        await Emulation.setDeviceMetricsOverride({ width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
        await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev); await installTeam(ev); await stubModels(ev);
        // cli-check answers from window.__ready (flipped by the test); settings writes are kept in window.__puts.
        await ev(`(() => { const real = window.fetch; window.__ready = { claude: false, codex: false, agy: false }; window.__puts = [];
            window.fetch = (u, o = {}) => { const url = new URL(String(u), location.href), p = url.pathname;
                if (p === '/api/system/cli-check') { const t = url.searchParams.get('type') || 'claude'; (window.__sources ||= []).push(url.searchParams.get('source') || ''); return Promise.resolve(Response.json({ agent_type: t, found: !!window.__ready[t], status: window.__ready[t] ? 'ok' : 'missing' })); }
                if (p === '/api/board/projects') return Promise.resolve(Response.json([]));
                if (p === '/api/settings' && o.method === 'PUT') { const b = JSON.parse(o.body); if (b.cli_path_claude === 'C:\\\\nowhere\\\\claude.exe') return Promise.resolve(Response.json({ error: 'cli_path_claude: no file at C:\\\\nowhere\\\\claude.exe' }, { status: 400 })); window.__puts.push(b); return Promise.resolve(Response.json({ ok: true })); }
                return real(u, o); };
            window.T.state.settings = { ...window.T.state.settings, inbox_welcome: 'on', inbox_welcome_done: '', inbox_welcome_setup: 'on', default_agent_type: 'claude' }; window.T.state.liveSessions = []; window.T.state.servers = []; window.switchNavTab('hub-inbox'); return true; })()`);
        await ev(`import((window.__coralStatic || '/static/') + 'inbox_tab.js').then(m => { m.updateInboxTab(); return m.selectInboxTab('needs'); }).then(() => true)`);
        const titles = () => ev(`[...document.querySelectorAll('#group-table-view .nl-row[data-needs-key*="welcome:"] .nl-title')].map(h => h.textContent.trim())`);
        await waitFor(`[...document.querySelectorAll('#group-table-view .nl-row[data-needs-key*="welcome:"] .nl-title')].some(h => /Get set up with Claude, Codex or Antigravity/.test(h.textContent))`, 'the set-up row appears while none is installed');
        const all = await titles();
        assert.ok(all.some(t => /Get set up with Claude, Codex or Antigravity/.test(t)), 'the set-up row is one of the welcome rows (the ledger orders them, no first-row slot): ' + JSON.stringify(all));
        assert.equal(await ev(`document.querySelectorAll('#group-table-view .nl-row .nl-actions').length`), 6, 'the five welcome rows and the set-up row');
        // The row's button opens the dialog: six supported providers, none installed, and the install line of each.
        await ev(`[...document.querySelectorAll('#group-table-view .nl-row .nl-actions button')].find(b => b.textContent === 'Set up an agent').click(); true`);
        await waitFor(`!!document.getElementById('setup-agent-modal') && [...document.querySelectorAll('#setup-agent-modal .setup-agent-status')].every(s => s.textContent === 'Not installed')`, 'the dialog says none is installed');
        assert.deepEqual(await ev(`[...document.querySelectorAll('#setup-agent-modal .setup-agent-top b')].map(b => b.textContent)`), ['Claude Code', 'Codex', 'Antigravity / Gemini', 'OpenCode', 'Hermes', 'Pi']);
        await ev(`document.querySelector('#setup-agent-modal .setup-agent-top button').click(); true`);
        assert.match(await ev(`document.querySelector('#setup-agent-modal .setup-agent-steps code').textContent`), /npm install -g @anthropic-ai\/claude-code/, 'Claude\'s own install line');
        // #583: installed somewhere else, the path is entered here. A refused one says the server's reason and what to do; an accepted one is saved and checked again.
        const typePath = v => ev(`(() => { const box = document.querySelector('#setup-agent-modal .setup-agent-path'), i = box.querySelector('input'); i.value = ${JSON.stringify(v)}; box.querySelector('button').click(); return true; })()`);
        await typePath('C:\\nowhere\\claude.exe');
        await waitFor(`/Not saved/.test(document.querySelector('#setup-agent-modal .setup-agent-path-note').textContent)`, 'a refused path says so');
        const refusedNote = await ev(`document.querySelector('#setup-agent-modal .setup-agent-path-note').textContent`);
        assert.match(refusedNote, /no file at C:\\nowhere\\claude\.exe/, 'the server\'s reason: ' + refusedNote);
        assert.match(refusedNote, /Enter the full path to the Claude Code program file, or set it in Settings > Providers/, 'and what to do: ' + refusedNote);
        await ev(`window.__sources = []; true`);
        await typePath('D:\\tools\\claude.exe');
        await waitFor(`document.querySelector('#setup-agent-modal .setup-agent-path-note').textContent === 'Saved.'`, 'an accepted path is saved and checked again');
        assert.ok((await ev(`window.__puts`)).some(p => p.cli_path_claude === 'D:\\tools\\claude.exe'), 'saved as cli_path_claude');
        assert.deepEqual(await ev(`window.__sources`), Array(6).fill('cli_recheck'), 'the check after a saved path is a re-check');
        assert.ok(await ev(`[...document.querySelectorAll('#setup-agent-modal .setup-agent-steps p')].some(p => /standalone installer from github\\.com\\/openai\\/codex/.test(p.textContent))`), 'Codex\'s steps name its standalone installer');
        // Codex gets installed: Check again says so, Continue ends it, the row goes and the default follows the agent that is ready.
        await ev(`window.__sources = []; window.__ready.codex = true; [...document.querySelectorAll('#setup-agent-modal .modal-actions button')].find(b => b.textContent === 'Check again').click(); true`);
        await waitFor(`/Codex is ready/.test(document.querySelector('#setup-agent-modal .setup-agent-result').textContent)`, 'Check again finds Codex');
        // #582: the dialog's Check again is a re-check, so the server re-reads the Path Windows keeps (a CLI installed after Coral started is found without a restart).
        assert.deepEqual(await ev(`window.__sources`), Array(6).fill('cli_recheck'), 'each of the six checks is sent as a re-check');
        await ev(`[...document.querySelectorAll('#setup-agent-modal .modal-actions button')].find(b => b.textContent === 'Continue').click(); true`);
        await waitFor(`!document.getElementById('setup-agent-modal') && ![...document.querySelectorAll('#group-table-view .nl-row[data-needs-key*="welcome:"] .nl-title')].some(h => /Get set up/.test(h.textContent))`, 'the dialog closes and the row is gone');
        const puts = await ev(`window.__puts`);
        assert.ok(puts.some(p => p.inbox_welcome_setup === 'off'), 'the row is turned off for good: ' + JSON.stringify(puts));
        assert.ok(puts.some(p => p.default_agent_type === 'codex'), 'the default agent follows the one that is ready (it was Claude, not installed): ' + JSON.stringify(puts));
        // The gate: with none installed, New agent opens the set-up dialog, not the launch form; Continue then opens the launch form.
        await ev(`window.__ready.codex = false; window.T.state.settings.default_agent_type = 'claude'; import((window.__coralStatic || '/static/') + 'setup_agent.js').then(m => m.readyProviders(true)).then(() => true)`);
        await ev(`window.showLaunchModal(); window._selectLaunchType('agent'); true`);
        await waitFor(`!!document.getElementById('setup-agent-modal')`, 'New agent with none installed opens the set-up dialog');
        assert.notEqual(await ev(`getComputedStyle(document.getElementById('launch-modal')).display`), 'flex', 'in place of the launch form');
        await ev(`window.__ready.claude = true; [...document.querySelectorAll('#setup-agent-modal .modal-actions button')].find(b => b.textContent === 'Check again').click(); true`);
        await waitFor(`/Claude Code is ready/.test(document.querySelector('#setup-agent-modal .setup-agent-result').textContent)`, 'Claude found');
        await ev(`[...document.querySelectorAll('#setup-agent-modal .modal-actions button')].find(b => b.textContent === 'Continue').click(); true`);
        await waitFor(`getComputedStyle(document.getElementById('launch-modal')).display === 'flex' && !!document.getElementById('launch-step-agent') && document.getElementById('launch-step-agent').style.display !== 'none'`, 'Continue opens the New agent form');
        await ev(`window.hideLaunchModal(); true`);
        // "Not now" does not stop the click: the launch form opens without an agent set up (Pi, Hermes or a custom CLI path).
        await ev(`window.__ready.claude = false; import((window.__coralStatic || '/static/') + 'setup_agent.js').then(m => m.readyProviders(true)).then(() => true)`);
        await ev(`window.showLaunchModal(); window._selectLaunchType('agent'); true`);
        await waitFor(`!!document.getElementById('setup-agent-modal')`, 'the dialog again');
        await ev(`[...document.querySelectorAll('#setup-agent-modal .modal-actions button')].find(b => b.textContent === 'Not now').click(); true`);
        await waitFor(`!document.getElementById('setup-agent-modal') && getComputedStyle(document.getElementById('launch-modal')).display === 'flex' && !!document.getElementById('launch-step-agent') && document.getElementById('launch-step-agent').style.display !== 'none'`, 'Not now continues to the New agent form');
        await ev(`window.hideLaunchModal(); window.__ready.claude = true; true`);
        // With one installed there is no dialog at all.
        await ev(`import((window.__coralStatic || '/static/') + 'setup_agent.js').then(m => m.readyProviders(true)).then(() => true)`);
        await ev(`window.showLaunchModal(); window._selectLaunchType('agent'); true`);
        await new Promise(r => setTimeout(r, 800)); // sleep-ok: give a wrongly opened dialog time to appear
        assert.equal(await ev(`!!document.getElementById('setup-agent-modal')`), false, 'one agent installed: New agent goes straight to the form');
        console.log('PASS the set-up row and the New agent gate');
    } finally { await client.close(); }
})().catch(e => { console.error(e); process.exit(1); });
