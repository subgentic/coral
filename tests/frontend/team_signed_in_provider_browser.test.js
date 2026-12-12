// Task #26035 (Codex walk #25966, Medium #2): on a computer where Claude is installed but not signed in and Codex is signed in, New team starts on Codex.
// The default members (Orchestrator, Lead, Reviewer) and Try a sample's members are Codex, and no Claude sign-in words show on Name & folder or in a member's editor.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const { install: installNT, openNewTeam, T, M, N } = require('./helpers/new_team');
const BASE = require('./test_base').BASE;
(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const { coralReady, settle } = require('./helpers/wait').bind(ev);
    let fails = 0;
    const dir = '/work/payments-app'; // the folder the New team suites use (helpers/new_team stubs it); nothing is made (no launch)
    const check = (ok, what) => { if (ok) console.log(`      [ok] ${what}`); else { fails++; console.log(`      [FAIL] ${what}`); } };
    const types = () => ev(`[...document.querySelectorAll('.team-agent-row .acf-agent-type')].map(e => e.value)`);
    const claudeWords = () => ev(`/Claude( Code)? is installed but not signed in|Fix \\d+ things? to continue/.test(document.getElementById('launch-modal')?.innerText || '')`); // what shows: the Claude tab's own panel, closed, keeps its notice for a person who opens it
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        for (const width of [1280, 390]) {
            await Emulation.setDeviceMetricsOverride({ width, height: 900, deviceScaleFactor: 1, mobile: width === 390 });
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(); await installNT(ev);
            // Claude and Codex are installed; only Codex is signed in (the server says signed_in only when asked with signin=1). Nothing else is installed.
            await ev(`(() => { const real = window.fetch; window.__cliAsks = []; window.fetch = (u, o) => { const p = new URL(String(u), location.href); if (p.pathname === '/api/system/cli-check') { const type = p.searchParams.get('type'), signin = p.searchParams.get('signin') === '1'; window.__cliAsks.push(type + (signin ? '+signin' : '')); const found = ['claude', 'codex'].includes(type); return Promise.resolve(Response.json({ agent_type: type, found, supported: true, ...(found && signin ? { signed_in: type === 'codex' } : {}) })); } return real(u, o); }; return true; })()`);
            await openNewTeam(ev, waitFor);
            await waitFor(`document.querySelectorAll('.team-agent-row').length === 3`, 'default team members');
            await waitFor(`window.__cliAsks.length >= 7`, 'the provider checks');
            await settle(400);
            check(await ev(`document.getElementById('team-agent-type').value`) === 'codex', `${width}: the team's provider is the signed-in Codex, not the signed-out Claude (${await ev(`document.getElementById('team-agent-type').value`)})`);
            const defaults = await types();
            check(defaults.length === 3 && defaults.every(t => t === 'codex'), `${width}: the Orchestrator, Lead and Reviewer are Codex: ${defaults}`);
            const t = T(ev, waitFor);
            await t.type('input', N.teamName, 'signin-test'); await t.type('input', N.folder, dir);
            await waitFor(`(() => { const h = document.querySelector('[data-launch-where="team"]'); return !!h && h.dataset.launchWhere === 'team'; })()`, 'the Name & folder setup check', 8000); await settle(1500); // it draws only what needs the person (task #24302): with Codex signed in, nothing
            check(!(await claudeWords()), `${width}: Name & folder says nothing about signing in to Claude`);
            await t.click('button', N.next); await t.step(2); await settle(300);
            // a member's editor opens on the member's provider: Codex, with no Claude Code sign-in prompt
            await ev(`(() => { const b = window.__nt.rows(window.__nt.dlg(${N.team})).find(x => window.__na.name(x) === 'Edit Orchestrator'); if (!b) return false; b.click(); return true; })()`);
            await waitFor(`!!window.__nt.dlg(${N.member})`, 'Edit member for the Orchestrator', 5000); await settle(1500);
            check(!(await claudeWords()), `${width}: Edit Orchestrator shows no Claude Code sign-in prompt`);
            await M(ev, waitFor).cancel();
            // Try a sample: its three members follow the team's provider too
            await ev(`(async () => { const m = await import((window.__coralStatic || '/static/') + 'team_wizard.js'); return true; })()`);
            await ev(`(async () => { await window.testTeamWizard(); await window.testTeamWizard(); return true; })()`); // the first press says what it replaces, the second does it (#10658)
            await waitFor(`[...document.querySelectorAll('.team-agent-row')].some(r => /Sample Builder/.test(r.textContent))`, 'the sample members', 6000);
            await settle(200);
            const sample = await types();
            check(sample.length === 3 && sample.every(t => t === 'codex'), `${width}: Try a sample's members are Codex: ${sample}`);
            check(!(await claudeWords()), `${width}: no Claude sign-in words with the sample`);
            await ev(`window.hideLaunchModal(); true`);
        }
        if (fails) { console.log(`FAIL team_signed_in_provider: ${fails}`); process.exitCode = 1; }
        else console.log('PASS New team starts on the signed-in Codex, not a signed-out Claude, at 1280 and 390');
    } finally { await client.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
