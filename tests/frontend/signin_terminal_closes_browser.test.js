// The sign-in terminal leaves the Agents list once its CLI is signed in (task #25804, the Windows CLI walk #24731: "Claude Code sign-in" stayed in the list after a successful sign-in).
// The real route opens the terminal (POST /api/system/cli-signin?terminal=1, from the signed-out notice's Sign in button), with Claude pointed at a stand-in script that prints a line and waits, as a
// real sign-in waits for the person; never a live sign-in. Check again first hears "still not signed in" (the terminal stays), then "signed in" (it closes). The runner's CLI path is put back and the
// terminal killed at the end in any case. 1280 px.
const assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const { connect } = require('./agent_view_harness');
const { coralReady } = require('./helpers/wait');
const BASE = require('./test_base').BASE;

(async () => {
    const { client, Page, Emulation, ev, waitFor } = await connect(); // the real live list
    const problems = [];
    const check = (ok, what) => { if (!ok) problems.push(what); };
    const S = `(window.__coralStatic || '/static/')`;
    const putPaths = paths => ev(`fetch('/api/settings', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(${JSON.stringify(paths)}) }).then(r => r.ok)`);
    let saved = null, opened = null;
    try {
        await Page.enable();
        await Emulation.setDeviceMetricsOverride({ width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
        await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await coralReady(ev);
        const before = await ev(`fetch('/api/settings').then(r => r.json())`), settings = before.settings || before;
        saved = { cli_path_claude: settings.cli_path_claude };
        const WIN = process.platform === 'win32', dir = fs.mkdtempSync(path.join(os.tmpdir(), 'signin-close-'));
        const file = path.join(dir, WIN ? 'claude.cmd' : 'claude');
        fs.writeFileSync(file, WIN ? '@echo off\r\necho Open the sign-in link to continue.\r\nping -n 600 127.0.0.1 >nul\r\n' : '#!/bin/sh\necho "Open the sign-in link to continue."\nexec sleep 600\n', { mode: 0o755 });
        assert.ok(await putPaths({ cli_path_claude: file }), 'the stand-in CLI is set');

        // the signed-out notice, and its Sign in button: the real route opens the terminal; the page keeps what it opened
        await ev(`(async () => { const real = fetch; window.__signed = false; window.__opened = null;
            window.fetch = (u, o) => { const p = new URL(String(u), location.href);
                if (p.pathname === '/api/system/cli-check' && p.searchParams.get('signin') === '1') return Promise.resolve(new Response(JSON.stringify({ found: true, signed_in: window.__signed }), { headers: { 'Content-Type': 'application/json' } }));
                const r = real(u, o); if (p.pathname === '/api/system/cli-signin') r.then(x => x.clone().json()).then(j => { window.__opened = j; }).catch(() => {}); return r; };
            const m = await import(${S} + 'provider_signin.js'); const box = m.signinNotice({ server: 'local', type: 'claude' }); box.id = 'fixture-signout'; document.body.append(box); return true; })()`);
        await ev(`document.querySelector('#fixture-signout .provider-signout-go').click(); true`);
        await waitFor(`!!window.__opened`, 'the sign-in reply', 10000);
        opened = await ev(`window.__opened`);
        assert.ok(opened.started && opened.session_id && opened.session_name, `the sign-in terminal opened: ${JSON.stringify(opened)}`);
        const row = `document.querySelector('.session-group-item[data-session-id="${opened.session_id}"]')`;
        const live = `(window._coralGetLiveSessions?.() || []).some(s => s.session_id === ${JSON.stringify(opened.session_id)})`;
        await waitFor(`!!${row}`, 'the sign-in terminal row in the Agents list', 10000);

        // still signed out: the terminal is the person's way in, and stays
        await ev(`document.querySelector('#fixture-signout .provider-signout-again').click(); true`);
        await waitFor(`/still not signed in/.test(document.querySelector('#fixture-signout .provider-signout-status').textContent)`, 'the signed-out answer', 5000);
        const kept = await ev(`fetch('/api/sessions/live').then(r => r.json()).then(d => (Array.isArray(d) ? d : d.sessions || []).some(s => s.session_id === ${JSON.stringify(opened.session_id)}))`);
        check(kept, 'signed out: the sign-in terminal stays');

        // signed in: the terminal has done its job and leaves the list
        await ev(`window.__signed = true; document.querySelector('#fixture-signout .provider-signout-again').click(); true`);
        await waitFor(`/is signed in/.test(document.querySelector('#fixture-signout .provider-signout-status').textContent)`, 'the signed-in answer', 5000);
        try { await waitFor(`!${row} && !${live}`, 'the sign-in terminal leaves the Agents list', 10000); } catch { check(false, `signed in: the sign-in terminal "${opened.session_name}" is still in the Agents list`); }
        const gone = await ev(`fetch('/api/sessions/live').then(r => r.json()).then(d => !(Array.isArray(d) ? d : d.sessions || []).some(s => s.session_id === ${JSON.stringify(opened.session_id)}))`);
        check(gone, 'signed in: the server no longer lists the sign-in terminal');
        if (process.env.CORAL_SCREENSHOT_DIR) { fs.mkdirSync(process.env.CORAL_SCREENSHOT_DIR, { recursive: true }); fs.writeFileSync(`${process.env.CORAL_SCREENSHOT_DIR}/signin_closed_1280.png`, Buffer.from((await Page.captureScreenshot({ format: 'png' })).data, 'base64')); }
    } finally {
        if (opened?.session_name) try { await ev(`fetch('/api/sessions/live/' + encodeURIComponent(${JSON.stringify(opened.session_name)}) + '/kill', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ agent_type: 'terminal', session_id: ${JSON.stringify(opened.session_id)} }) }); true`); } catch (e) {}
        if (saved) try { await putPaths(saved); } catch (e) {}
        await client.close();
    }
    assert.deepEqual(problems, [], 'sign-in terminal close:\n  ' + problems.join('\n  '));
    console.log('PASS the sign-in terminal stays while signed out and leaves the Agents list once the CLI is signed in');
})().catch(e => { console.error(e); process.exit(1); });
