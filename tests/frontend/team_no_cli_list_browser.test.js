// No coding tool installed (task #23974, QA's SHOULD on task #23897): the New team dialog listed nothing and a toast pointed to Settings > Providers.
// It now lists the six supported tools in the dialog itself, each with its install command, the same list and words as the Set up dialog (setup_agent.js);
// no Grok (the Operator). Check again finds a tool installed meanwhile: the list goes and the team takes that tool. At 1280 and 390 px nothing runs sideways.
// Drives Chrome over CDP through agent_view_harness.js; only GET /api/system/cli-check is stubbed.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const { install: installNT, N, T } = require('./helpers/new_team');
const BASE = require('./test_base').BASE;
(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const { coralReady } = require('./helpers/wait').bind(ev);
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        for (const width of [1280, 390]) {
            await Emulation.setDeviceMetricsOverride({ width, height: 900, deviceScaleFactor: 1, mobile: width === 390 });
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(); await installNT(ev);
            await ev(`(() => { window.__found = []; window.__toasts = []; const real = window.fetch; window.fetch = (u, o) => { const p = new URL(String(u), location.href); if (p.pathname === '/api/system/cli-check') { const type = p.searchParams.get('type'); return Promise.resolve(Response.json({ agent_type: type, found: window.__found.includes(type), supported: true })); } return real(u, o); };
                new MutationObserver(ms => { for (const m of ms) for (const n of m.addedNodes) if (n.nodeType === 1 && /toast/.test(n.className)) window.__toasts.push(n.textContent); }).observe(document.body, { childList: true, subtree: true }); return true; })()`);
            await ev(`(async () => { await window.showLaunchModal(); const c = document.querySelector('#launch-step-chooser [data-arg="team"]'); if (c && c.getClientRects().length) c.click(); return true; })()`);
            await require('./helpers/new_agent').passComputerStep(ev, waitFor);
            await waitFor(`!!document.getElementById('setup-agent-modal')`, 'the Set up dialog (no tool installed)', 8000);
            await ev(`[...document.querySelectorAll('#setup-agent-modal button')].find(b => b.textContent.trim() === 'Not now').click(); true`);
            await waitFor(`!!window.__nt.dlg(${N.team})`, 'the New team dialog after Not now', 8000);
            await T(ev, waitFor).to(2, {}); // the templates are on step 2, Members: the list is above them
            await waitFor(`(() => { const l = document.querySelector('.team-no-cli'); return !!l && l.getClientRects().length > 0; })()`, 'the install list in the New team dialog', 8000);
            const got = await ev(`(() => { const l = document.querySelector('.team-no-cli'), d = window.__nt.dlg(${N.team});
                return { inDialog: !!d && d.contains(l), text: l.textContent, rows: [...l.querySelectorAll('li')].map(li => ({ name: li.querySelector('b')?.textContent, cmd: li.querySelector('code')?.textContent, copy: !!li.querySelector('button') })),
                    toasts: window.__toasts, wide: document.documentElement.scrollWidth > innerWidth + 1, fits: l.scrollWidth <= l.clientWidth + 1 }; })()`);
            const cmds = await ev(`import((window.__coralStatic || '/static/') + 'cli_check.js').then(m => { const win = /^Win/i.test(navigator.userAgentData?.platform || navigator.platform || ''); return ['claude', 'codex', 'agy', 'opencode', 'hermes', 'pi'].map(t => { const info = m.CLI_INSTALL_INSTRUCTIONS[t]; return (win && info.winCmd) || info.cmd; }); })`); // the Set up dialog's own commands for this browser/server OS, including Windows' PowerShell installer
            assert.ok(got.inDialog, `${width}: the list is in the New team dialog`);
            assert.deepEqual(got.rows.map(r => r.name), ['Claude Code', 'Codex', 'Antigravity / Gemini', 'OpenCode', 'Hermes', 'Pi'], `${width}: the Set up dialog's six tools`);
            assert.deepEqual(got.rows.map(r => r.cmd), cmds, `${width}: each with its install command`);
            assert.ok(got.rows.every(r => r.copy), `${width}: each command has Copy`);
            assert.doesNotMatch(got.text, /grok/i, `${width}: no Grok`);
            assert.ok(!got.toasts.some(t => /No supported CLI/i.test(t)), `${width}: no toast: ${JSON.stringify(got.toasts)}`);
            assert.equal(got.wide, false, `${width}: nothing runs sideways`); assert.ok(got.fits, `${width}: the list fits its width (a long command wraps)`);
            await ev(`window.__found = ['codex']; [...document.querySelectorAll('.team-no-cli button')].find(b => /Check again/.test(b.textContent)).click(); true`);
            await waitFor(`!document.querySelector('.team-no-cli') || document.querySelector('.team-no-cli').getClientRects().length === 0`, 'the list goes once a tool is found', 8000);
            assert.equal(await ev(`document.getElementById('team-agent-type').value`), 'codex', `${width}: the team takes the tool found`);
            await ev(`window.hideLaunchModal(); true`);
        }
        console.log('PASS no coding tool: the New team dialog lists the six tools with their install commands at 1280 and 390');
    } finally { await client.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
