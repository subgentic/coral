// #27972: a plain final plan question in a scripted Codex rollout, no ask tool or real CLI.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const nodeOs = require('node:os');
const nodePath = require('node:path');
const { connect } = require('./agent_view_harness');
const { removeBoards, removeTeams } = require('./helpers/board_cleanup');
const { coralReady } = require('./helpers/wait');

const REPLY = 'Please approve this plan: `plan.md`';
// Representative trailing offer, not captured output. It must remain idle.
const DONE = 'The implementation is complete.\n\nWould you like me to add more tests?';
(async () => {
    const { client, Page, ev, waitFor } = await connect();
    const settingsGuard = await require('./helpers/settings_guard').guardSettings();
    const found = [];
    const check = (ok, msg) => { if (!ok) found.push(msg); };
    let mockPath, dir, started = [];
    try {
        await Page.enable(); await Page.navigate({ url: process.env.CORAL_TEST_URL + '/' }); await Page.loadEventFired(); await coralReady(ev);
        const settingsNow = await ev(`fetch('/api/settings').then(r => r.json()).then(d => d.settings || d)`);
        mockPath = settingsNow.cli_path_codex;
        assert.match(nodePath.basename(mockPath || ''), /^mock-agent(?:\.exe)?$/, 'the runner configures its own mock-agent, never a real CLI');
        dir = fs.mkdtempSync(nodePath.join(nodeOs.tmpdir(), 'codex-mock-'));
        const q = x => "'" + x.replace(/'/g, "'\\''") + "'";
        fs.writeFileSync(nodePath.join(dir, 'replies.json'), JSON.stringify([{ text: REPLY }, { when: 'Approved, go ahead', text: DONE }]));
        const mockEnv = { MOCK_AGENT_CODEX: '1', MOCK_AGENT_FIRST_TURN: '1', MOCK_AGENT_READY: '1', MOCK_AGENT_QUIET: '1', MOCK_AGENT_REPLIES: nodePath.join(dir, 'replies.json') };
        if (process.env.CODEX_HOME) mockEnv.CODEX_HOME = process.env.CODEX_HOME;
        let cliPath = nodePath.join(dir, 'codex');
        if (process.platform === 'win32') {
            // A script cannot be a program on Windows. As a real Codex there is npm's .cmd shim that runs node on a script, which Coral unwraps to node.exe and the script (#16224): the same shape here, the script starting the stand-in with its environment.
            cliPath = nodePath.join(dir, 'codex.cmd');
            fs.writeFileSync(nodePath.join(dir, 'codex.js'), `const c = require(${JSON.stringify(nodePath.join(__dirname, 'helpers', 'child_process.js'))}).spawn(${JSON.stringify(mockPath)}, process.argv.slice(2), { stdio: 'inherit', env: { ...process.env, ...${JSON.stringify(mockEnv)} } });\nc.on('exit', code => process.exit(code === null ? 1 : code));\n`);
            fs.writeFileSync(cliPath, ['@ECHO off', 'GOTO start', ':find_dp0', 'SET dp0=%~dp0', 'EXIT /b', ':start', 'SETLOCAL', 'CALL :find_dp0', '',
                'IF EXIST "%dp0%\\node.exe" (', '  SET "_prog=%dp0%\\node.exe"', ') ELSE (', '  SET "_prog=node"', '  SET PATHEXT=%PATHEXT:;.JS;=;%', ')', '',
                'endLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & "%_prog%"  "%dp0%\\codex.js" %*', ''].join('\r\n'));
        } else {
            fs.writeFileSync(cliPath, '#!/bin/sh\n' + Object.entries(mockEnv).map(([k, v]) => k + '=' + q(v)).join(' ') + ' exec ' + q(mockPath) + ' "$@"\n', { mode: 0o755 });
        }
        await ev(`fetch('/api/settings', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ cli_path_codex: ${JSON.stringify(cliPath)} }) }).then(r => r.ok)`);
        const folder = nodePath.join(await ev(`String(document.body.dataset.coralRoot || '')`), 'coral-home', 'codex-plan-team'); // the one place a launch makes a folder
        const body = { board_name: 'codex-plan-team', working_dir: folder, create_dir: true, agent_type: 'codex', agents: [{ name: 'Orchestrator', agent_type: 'codex', permission_mode: 'default', flags: ['--permission-mode', 'acceptEdits'], prompt: 'Say hello and ask me which stack to use.' }] };
        const reply = await ev(`fetch('/api/sessions/launch-team', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(${JSON.stringify(body)}) }).then(r => r.json())`);
        check(reply && reply.ok, 'the Codex team launched: ' + JSON.stringify(reply).slice(0, 300));
        started = await ev(`fetch('/api/sessions/live').then(r => r.json()).then(l => (Array.isArray(l) ? l : l.sessions || []).filter(s => s.board_label === 'codex-plan-team').map(s => ({ name: s.name, id: s.session_id, type: s.agent_type, board: s.board_project })))`);
        await waitFor(`fetch('/api/sessions/live').then(r => r.json()).then(l => JSON.stringify(l).includes(${JSON.stringify(REPLY)}))`, 'the first reply in /api/sessions/live', 40000).catch(() => check(false, 'the first reply never reached /api/sessions/live'));
        const sid = started[0]?.id;
        assert.ok(sid, 'the mock Codex session exists');
        await waitFor(`fetch('/api/sessions/live').then(r=>r.json()).then(l=>(Array.isArray(l)?l:l.sessions||[]).some(x=>x.session_id===${JSON.stringify(sid)} && x.waiting_for_input===true && x.waiting_kind==='question' && !x.working && !x.not_started))`, 'the completed plain question waits for the person', 30000);
        await waitFor(`fetch('/api/needs-you').then(r=>r.json()).then(d=>d.items.some(i=>i.id===${JSON.stringify('agent:'+sid)} && i.line.includes(${JSON.stringify(REPLY)})))`, 'the plain question in the real Needs you feed', 20000);
        await ev(`window.switchNavTab('hub-inbox'); true`);
        await ev(`import((window.__coralStatic||'/static/')+'inbox_tab.js').then(m=>m.selectInboxTab('needs')).then(()=>true)`);
        await waitFor(`document.querySelector('#group-table-view')?.textContent.includes(${JSON.stringify(REPLY)})`, 'the person can read the question in Inbox without opening the agent', 20000);
        assert.ok(await ev(`Number(document.getElementById('nav-tab-hub-inbox-badge')?.textContent) > 0`), 'Needs you no longer says zero');
        const sent = await ev(`fetch('/api/sessions/live/'+encodeURIComponent(${JSON.stringify(started[0].name)})+'/send', {method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({agent_type:'codex',session_id:${JSON.stringify(sid)},command:'Approved, go ahead.'})}).then(async r=>({status:r.status,body:await r.json()}))`);
        assert.equal(sent.status,200,'the person can answer the plain question: '+JSON.stringify(sent));
        assert.ok(!sent.body.held,'an ordinary chat answer is not held behind a fabricated dialog');
        await waitFor(`fetch('/api/sessions/live').then(r=>r.json()).then(l=>(Array.isArray(l)?l:l.sessions||[]).some(x=>x.session_id===${JSON.stringify(sid)} && x.last_message?.text===${JSON.stringify(DONE.replace(/\s+/g, ' '))} && !x.waiting_for_input && x.awaiting_user))`, 'a real chat reply clears the question and a normal answer stays idle', 30000, `fetch('/api/sessions/live').then(r=>r.json()).then(l=>(Array.isArray(l)?l:l.sessions||[]).find(x=>x.session_id===${JSON.stringify(sid)}))`);
        await waitFor(`fetch('/api/needs-you').then(r=>r.json()).then(d=>!d.items.some(i=>i.id===${JSON.stringify('agent:'+sid)}))`, 'the answered question leaves Needs you', 15000);
        console.log('PASS scripted Codex final plan question reaches live state, Needs you feed and Inbox; ordinary reply clears it');
    } finally {
        try { if (typeof mockPath === 'string') await ev(`fetch('/api/settings', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ cli_path_codex: ${JSON.stringify(mockPath)} }) }).then(r => r.ok)`); } catch (e) {}
        for (const a of started) { try { await ev(`fetch('/api/sessions/live/' + encodeURIComponent(${JSON.stringify(a.name)}) + '/kill', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ agent_type: ${JSON.stringify(a.type)}, session_id: ${JSON.stringify(a.id)} }) }).then(r => r.status)`); } catch (e) {} }
        await removeBoards(ev, [started[0]?.board]); await removeTeams(ev, [started[0]?.board]);
        await settingsGuard.restore();
        client.close();
    }
    assert.equal(found.length, 0, '\n' + found.join('\n'));
    console.log('codex_plan_question: ok');
})().catch(e => { console.error(e); process.exit(1); });
