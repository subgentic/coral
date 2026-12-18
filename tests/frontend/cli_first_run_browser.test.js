// First run (#5835): a CLI that is not installed is said where the person is looking, and can be checked again. Before, the check ("claude CLI was not found", Check again) sat inside the
// collapsed More options of the New Agent dialog, so the first sign was the "CLI Not Found" dialog after pressing Launch, which could not check again: after installing, OK, Launch, and a Coral
// that was started before the install may not see it. Now the line is under the folder, and the Not Found dialog has Check again: found -> it closes and launches; not found -> it says so.
// Drives Chrome over CDP against the isolated dev server; the CLI check and the launch are answered by the test.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;
const { setTheme, installAudit, auditRegion } = require('./helpers/contrast');
const { coralReady } = require('./helpers/wait');

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        await Emulation.setDeviceMetricsOverride({ width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
        await Page.navigate({ url: BASE }); await Page.loadEventFired(); await install();
        await coralReady(ev, 'startup', 'liveList', 'settings');
        await ev(`(() => { window.__found = false; window.__launches = []; window.__checks = [];
            const real = window.fetch; const json = (b, status = 200) => Promise.resolve(new Response(JSON.stringify(b), { status, headers: { 'content-type': 'application/json' } }));
            window.fetch = (u, o = {}) => { const p = new URL(String(u), location.href), m = o.method || 'GET';
                if (p.pathname === '/api/system/cli-check') { window.__checks.push(p.search); if (p.searchParams.get('type') !== 'claude') return json({ status: 'unknown' }); /* #18752: another agent that cannot be told is neither ready nor missing, so the set-up step stays out of the way and the default stays Claude */ return window.__found ? json({ found: true, version: '1', status: 'available' }) : json({ found: false, status: 'missing', install_command: 'npm install -g @anthropic-ai/claude-code', install_url: 'https://code.claude.com/docs/en/overview' }); }
                if (p.pathname === '/api/sessions/launch' && m === 'POST') { window.__launches.push(1); return window.__found ? json({ session_name: 'first', session_id: 'sid-first' }) : json({ error: 'claude CLI not found. Install it: npm install -g @anthropic-ai/claude-code' }, 500); }
                if (p.pathname === '/api/board/projects') return json([]);
                return real(u, o); };
            return true; })()`);

        console.log('1. the missing CLI is said on step 3, in the Agent tab beside Launch');
        await ev(`(async () => { await window.showLaunchModal(); window._selectLaunchType('agent'); { const d = document.getElementById('launch-dir'); if (!d.value) d.value = '/tmp'; window._launchStage('agent'); } return true; })()`);
        await waitFor(`(() => { const s = document.getElementById('launch-cli-slot'); const w = s && s.querySelector('.acf-cli-warning'); return !!w && w.offsetParent !== null && /claude CLI was not found/.test(w.textContent); })()`, 'the line on step 3', 8000);
        const line = await ev(`(() => { const s = document.getElementById('launch-cli-slot'); const w = s.querySelector('.acf-cli-warning'); const r = w.getBoundingClientRect(); const go = document.getElementById('launch-agent-go');
            return { stage: document.getElementById('launch-step-agent').dataset.stage, goShown: !go.hidden, button: [...w.querySelectorAll('button')].map(b => b.textContent), command: /npm install -g @anthropic-ai\\/claude-code/.test(w.textContent), role: w.getAttribute('role'), inForm: !!document.querySelector('#launch-agent-acf .acf-top-row ~ .acf-cli-warning') }; })()`);
        assert.deepEqual(line, { stage: 'agent', goShown: true, button: ['Check again', 'Set path'], command: true, role: 'status', inForm: false });

        await installAudit(ev);
        for (const theme of ['dark', 'light']) {
            await setTheme(ev, theme);
            const audit = await auditRegion(ev, ['#launch-cli-slot']);
            assert.ok(audit.checked > 0 && !audit.fails.length, `${theme}: the line holds 4.5:1: ` + JSON.stringify(audit.fails).slice(0, 300));
        }
        await setTheme(ev, 'dark');

        console.log('2. its Check again looks again, and the line goes when the CLI is there');
        await ev(`window.__found = true; document.querySelector('#launch-cli-slot .acf-cli-warning button').click(); true`);
        await waitFor(`getComputedStyle(document.querySelector('#launch-cli-slot .acf-cli-warning')).display === 'none'`, 'the line gone', 8000);
        assert.ok((await ev(`window.__checks`)).some(q => /source=cli_recheck/.test(q)), 'the recheck says it is one');

        console.log('3. while it is missing, Launch is off (no second dialog), the message is its reason, the vendor page comes before the command; found: Launch works');
        await ev(`window.__found = false; window.__launches.length = 0; document.getElementById('launch-dir').value = '/tmp'; true`);
        await ev(`window._selectLaunchType('back'); window._selectLaunchType('agent'); { const d = document.getElementById('launch-dir'); if (!d.value) d.value = '/tmp'; window._launchStage('agent'); } true`);
        await ev(`window.__coral._checkAgentCLI('claude', document.querySelector('#launch-cli-slot .acf-cli-warning'), true); true`); // a fresh look: the last answer (found) is cached for 30 s
        try {
            await waitFor(`(() => { const w = document.querySelector('#launch-cli-slot [data-blocks-launch]'), go = document.getElementById('launch-agent-go'); return !!w && !!go && go.disabled && go.getAttribute('aria-describedby') === w.id; })()`, 'the missing CLI blocks the launch and is the button\'s reason (the cli-blocks-launch event has run)', 8000);
        } catch (e) { // what was false, so a flaky run names it (task #24755); the wait and its time are unchanged and the run still fails
            const state = await ev(`JSON.stringify({ found: window.__found, checks: window.__checks, goDisabled: document.getElementById('launch-agent-go')?.disabled, describedBy: document.getElementById('launch-agent-go')?.getAttribute('aria-describedby'), blockers: [...document.querySelectorAll('#launch-step-agent [data-blocks-launch]')].map(b => ({ id: b.id, cls: String(b.className).slice(0, 40), inSlot: !!b.closest('#launch-cli-slot') })), lines: [...document.querySelectorAll('#launch-cli-slot .acf-cli-warning')].map(l => ({ id: l.id, shown: l.style.display !== 'none', text: l.textContent.slice(0, 60) })) })`).catch(x => 'state unreadable: ' + x.message);
            e.message += ' | state at the timeout: ' + state;
            throw e;
        }
        const off = await ev(`(() => { const go = document.getElementById('launch-agent-go'), w = document.querySelector('#launch-cli-slot [data-blocks-launch]'); const links = [...w.querySelectorAll('p')].map(p => p.textContent.slice(0, 12));
            go.click(); window.launchSession(); return { disabled: go.disabled, describedBy: go.getAttribute('aria-describedby') === w.id, order: links, launches: window.__launches.length, dialog: !!document.querySelector('body > .modal:not([id]) [data-action="recheck"]') }; })()`);
        assert.deepEqual(off, { disabled: true, describedBy: true, order: process.platform === 'win32' ? ['Install it f', 'In your term', 'Run this in '] : ['Install it f', 'In your term'], launches: 0, dialog: false });
        const formLayout = await ev(`(() => { const w = document.querySelector('#launch-cli-slot [data-blocks-launch]'); const link = w.querySelector('.cli-install-link'); const fold = w.querySelector('details.cli-advanced-fold'); return { linkFirst: !!link && !!fold && !!(link.compareDocumentPosition(fold) & Node.DOCUMENT_POSITION_FOLLOWING), foldClosed: !!fold && !fold.open, cmdInFold: !!fold && !!fold.querySelector('code') }; })()`);
        assert.deepEqual(formLayout, { linkFirst: true, foldClosed: true, cmdInFold: true }, 'install link before Advanced; command inside the closed fold');
        await ev(`window.__found = true; document.querySelector('#launch-cli-slot .acf-cli-warning button').click(); true`);
        await waitFor(`!document.getElementById('launch-agent-go').disabled`, 'Launch is back once the CLI is found', 8000);
        await ev(`document.getElementById('launch-agent-go').click(); true`);
        await waitFor(`window.__launches.length === 1`, 'the launch after the CLI was found', 8000);
        // the new chat opens, and that is the answer: no 'Launched' toast over its header (#11304; the name the chat shows is the list's, the folder, #5895, #5990)
        await new Promise(r => setTimeout(r, 1500)); // sleep-ok: a toast for a launch would be up within a frame or two of the dialog closing
        assert.deepEqual(await ev(`[...document.querySelectorAll('.toast .toast-message')].map(t => t.textContent).filter(t => /^Launched/.test(t))`), [], 'the chat opens: no Launched toast sits over it');

        console.log('4. a launch that is not the New Agent dialog (a board launch) has no form to repeat: Check again says to press Launch again, and never calls launchSession');
        const modalGone = `!document.querySelector('body > .modal:not([id]) [data-action="recheck"]')`;
        await ev(`window.__found = false; window.__launchSessionCalls = 0; const orig = window.launchSession; window.launchSession = (...a) => { window.__launchSessionCalls++; return orig && orig(...a); }; true`);
        await ev(`import((window.__coralStatic || '/static/') + 'cli_dialogs.js').then(m => { m._showCLINotFoundModal('claude', 'local'); return true; })`);
        await waitFor(`!!document.querySelector('body > .modal:not([id]) [data-action="recheck"]')`, 'the dialog without a retry', 8000);
        const dialogLayout = await ev(`(() => { const d = document.querySelector('body > .modal:not([id]) .cli-dialog'); const link = d.querySelector('.cli-dialog-link'); const fold = d.querySelector('details.cli-dialog-advanced'); return { linkFirst: !!link && !!fold && !!(link.compareDocumentPosition(fold) & Node.DOCUMENT_POSITION_FOLLOWING), foldClosed: !!fold && !fold.open, cmdInFold: !!fold && !!fold.querySelector('code') }; })()`);
        assert.deepEqual(dialogLayout, { linkFirst: true, foldClosed: true, cmdInFold: true }, 'modal: install link before Advanced; command inside the closed fold');
        const live = await ev(`(() => { const e = document.querySelector('body > .modal:not([id]) .cli-recheck-status'); return { role: e.getAttribute('role'), hidden: e.hidden, display: getComputedStyle(e).display, text: e.textContent }; })()`);
        assert.deepEqual(live, { role: 'status', hidden: false, display: 'block', text: '' }, 'the live region is displayed and empty before the first answer');
        await ev(`window.__found = true; document.querySelector('body > .modal:not([id]) [data-action="recheck"]').click(); true`);
        await waitFor(`/^Found it\. Press Launch again\.$/.test((document.querySelector('body > .modal:not([id]) .cli-recheck-status') || {}).textContent || '')`, 'the found-it words', 8000);
        assert.equal(await ev(`window.__launchSessionCalls`), 0, 'launchSession is not called');
        assert.equal(await ev(modalGone), false, 'the dialog stays: nothing was closed');
        assert.equal(await ev(`document.querySelector('body > .modal:not([id]) [data-action="recheck"]').disabled`), false, 'the button is usable again');
        await ev(`document.querySelector('body > .modal:not([id]) [data-action="close"]').click(); true`);

        console.log('5. a caller that gives its own retry gets exactly that retry');
        await ev(`window.__found = false; window.__myRetry = 0; true`);
        await ev(`import((window.__coralStatic || '/static/') + 'launch_core.js').then(m => { m._launchOn('local', '/api/sessions/launch', { working_dir: '/tmp' }, 'claude', { retry: () => { window.__myRetry++; } }); return true; })`);
        await waitFor(`!!document.querySelector('body > .modal:not([id]) [data-action="recheck"]')`, 'the dialog with a retry', 8000);
        await ev(`window.__found = true; document.querySelector('body > .modal:not([id]) [data-action="recheck"]').click(); true`);
        await waitFor(`window.__myRetry === 1`, "the caller's retry", 8000);
        assert.equal(await ev(`window.__launchSessionCalls`), 0, 'still no launchSession');
        assert.equal(await ev(modalGone), true, 'the dialog closed');

        console.log('6. the real board launch (launchDefaultAgent): Check again does not launch from the New Agent dialog or repeat the board launch by itself');
        await ev(`window.__found = false; window.__launches.length = 0; window.__launchSessionCalls = 0; true`);
        await ev(`import((window.__coralStatic || '/static/') + 'board_launches.js').then(m => { m.launchDefaultAgent('/tmp', 'local'); return true; })`);
        await waitFor(`!!document.querySelector('body > .modal:not([id]) [data-action="recheck"]')`, 'the Not Found dialog from the board launch', 10000);
        assert.equal(await ev(`window.__launches.length`), 1, 'the board launch was tried once');
        await ev(`window.__found = true; document.querySelector('body > .modal:not([id]) [data-action="recheck"]').click(); true`);
        await waitFor(`/^Found it\. Press Launch again\.$/.test((document.querySelector('body > .modal:not([id]) .cli-recheck-status') || {}).textContent || '')`, 'the found-it words from the board launch', 8000);
        assert.equal(await ev(`window.__launchSessionCalls`), 0, 'launchSession (the New Agent dialog) is not run from a board launch');
        assert.equal(await ev(`window.__launches.length`), 1, 'and nothing launched a second time');
        await ev(`document.querySelector('body > .modal:not([id]) [data-action="close"]').click(); true`);
        console.log('PASS the missing CLI is said early and can be checked again');
    } finally { await client.close(); }
})().catch(e => { console.error(e); process.exit(1); });
