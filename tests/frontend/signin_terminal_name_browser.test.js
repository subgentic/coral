// A sign-in terminal is named for the CLI it signs in to (task #24069, the Claude getting-started walk #24049 M1): Sign in to Claude Code opened a terminal that the agent list, the terminal header and
// the "needs your answer" toast all called "OpenCode sign-in", in a folder group "claude" (Coral's data/claude). For Claude and for Codex, the real sign-in route (POST /api/system/cli-signin?terminal=1)
// opens a terminal named "Claude Code sign-in" / "Codex sign-in", in the "sign-in" folder group. Claude and Codex are pointed at a stand-in script that prints a line and waits, as a real sign-in waits
// for the person (the runner's mock agent ends at once, and its terminal with it); never a live sign-in. The runner's CLI paths are put back and each terminal is killed at the end. 1280 px.
const assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const { connect } = require('./agent_view_harness');
const { coralReady } = require('./helpers/wait');
const BASE = require('./test_base').BASE;

const WANT = { claude: 'Claude Code sign-in', codex: 'Codex sign-in' };
(async () => {
    const { client, Page, Emulation, ev, waitFor } = await connect(); // the real live list: no PRELOAD/install, whose stand-in agents replace it
    const problems = [], opened = [];
    const check = (ok, what) => { if (!ok) problems.push(what); };
    const S = `(window.__coralStatic || '/static/')`;
    const putPaths = paths => ev(`fetch('/api/settings', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(${JSON.stringify(paths)}) }).then(r => r.ok)`);
    const shot = async n => { const d = process.env.CORAL_SCREENSHOT_DIR; if (!d) return; fs.mkdirSync(d, { recursive: true }); fs.writeFileSync(`${d}/${n}.png`, Buffer.from((await Page.captureScreenshot({ format: 'png' })).data, 'base64')); };
    let saved = null;
    try {
        await Page.enable();
        await Emulation.setDeviceMetricsOverride({ width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
        await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await coralReady(ev);
        const before = await ev(`fetch('/api/settings').then(r => r.json())`), settings = before.settings || before;
        saved = { cli_path_claude: settings.cli_path_claude, cli_path_codex: settings.cli_path_codex };
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'signin-name-')), stand = {};
        // Windows runs only .exe/.cmd/.bat/.com/.ps1 as a CLI (agent.isExecutableFile), so there the stand-in is a batch file, which the login line runs from PowerShell (as terminal_open_from_card's does)
        const WIN = process.platform === 'win32';
        for (const type of ['claude', 'codex']) {
            const file = stand['cli_path_' + type] = path.join(dir, WIN ? type + '.cmd' : type);
            fs.writeFileSync(file, WIN ? '@echo off\r\necho Open the sign-in link to continue.\r\nping -n 600 127.0.0.1 >nul\r\n' : '#!/bin/sh\necho "Open the sign-in link to continue."\nexec sleep 600\n', { mode: 0o755 });
        }
        assert.ok(await putPaths(stand), 'the stand-in CLIs are set');
        for (const type of ['claude', 'codex']) {
            const tag = `${type}:`;
            const r = await ev(`fetch('/api/system/cli-signin?type=${type}&terminal=1', { method: 'POST' }).then(r => r.json())`);
            if (!r.started || !r.session_id) { check(false, `${tag} the sign-in terminal did not open: ${JSON.stringify(r)}`); continue; }
            opened.push(r);
            const row = `document.querySelector('.session-group-item[data-session-id="${r.session_id}"]')`;
            await waitFor(`!!${row}`, `${tag} the sign-in terminal's row in the agent list`, 10000);
            // the row's name, and the folder group it sits in (the nearest group header above it)
            const seen = await ev(`(() => { const li = ${row}; let h = li.previousElementSibling; while (h && !h.classList.contains('session-group-header')) h = h.previousElementSibling;
                return { row: li.textContent.replace(/\\s+/g, ' ').trim(), group: h ? h.querySelector('.group-name-text')?.textContent.trim() : null }; })()`);
            check(seen.row.includes(WANT[type]) && !seen.row.includes('OpenCode'), `${tag} the agent list row says ${WANT[type]}: ${JSON.stringify(seen.row)}`);
            check(seen.group === 'sign-in', `${tag} the row is in the "sign-in" folder group, not one named for the CLI: ${JSON.stringify(seen.group)}`);
            // the terminal header
            await ev(`window.selectLiveSession(${JSON.stringify(r.session_name)}, 'terminal', ${JSON.stringify(r.session_id)}); true`);
            await waitFor(`(document.getElementById('session-name')?.textContent || '').trim() !== ''`, `${tag} the header`, 8000).catch(() => {});
            const head = await ev(`(document.getElementById('session-name')?.textContent || '').trim()`);
            check(head === WANT[type], `${tag} the header says ${WANT[type]}: ${JSON.stringify(head)}`);
            await shot(`signin_terminal_${type}_1280`);
            // the "needs your answer" toast for it, from the session as the live list has it
            const toast = await ev(`(async () => { const s = (window._coralGetLiveSessions?.() || []).find(x => x.session_id === ${JSON.stringify(r.session_id)}); if (!s) return null;
                document.querySelectorAll('.notification-toast').forEach(t => t.remove());
                (await import(${S} + 'needs_input_alert.js')).raiseNeedsInputAlert({ ...s, waiting_since: 'test-${type}' }, s.session_id);
                return document.querySelector('.notification-toast-title')?.textContent.replace(/\\s+/g, ' ').trim() || null; })()`);
            check(toast === `⏳ ${WANT[type]} needs your answer`, `${tag} the toast names ${WANT[type]}: ${JSON.stringify(toast)}`);
        }
    } finally {
        for (const r of opened) {
            try { await ev(`fetch('/api/sessions/live/' + encodeURIComponent(${JSON.stringify(r.session_name)}) + '/kill', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ agent_type: 'terminal', session_id: ${JSON.stringify(r.session_id)} }) }).then(r => r.ok)`); } catch (e) {}
        }
        if (saved) try { await putPaths(saved); } catch (e) {}
        await client.close();
    }
    assert.deepEqual(problems, [], 'sign-in terminal names:\n  ' + problems.join('\n  '));
    console.log('PASS the Claude Code and Codex sign-in terminals are named for their CLI in the agent list, the header and the toast, in the "sign-in" folder group');
})().catch(e => { console.error(e); process.exit(1); });
