// The stand-in agent as Codex (#24081, cmd/mock-agent MOCK_AGENT_CODEX=1): a Codex member launched on it shows its first reply in /api/sessions/live and its scripted command raises a question in Needs you,
// with no live model. The stand-in writes Codex's rollout file, which is where Coral reads a Codex agent's chat and state from.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const nodeOs = require('node:os');
const nodePath = require('node:path');
const { connect } = require('./agent_view_harness');
const { removeBoards, removeTeams } = require('./helpers/board_cleanup');
const { coralReady } = require('./helpers/wait');

const REPLY = 'Codex stand-in here: the team is ready.';
const TASK = 'Walk task from the Codex stand-in';
const QUESTION = 'Which stack should the team use for the walk?';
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
        fs.writeFileSync(nodePath.join(dir, 'plan.md'), '# The walk plan\n\nOne small web app.\n');
        const command = [`coral-board task add ${q(TASK)} --priority low --body ${q('Made by the Codex stand-in.')}`, `coral-board post --ask ${q('@Operator ' + QUESTION)}`, `coral-agent artifact upload ${q(nodePath.join(dir, 'plan.md'))} --tag ${q('for review')} --question ${q('Approve the walk plan?')}`].join(' && ');
        // the notice the new task sends gets the same answer, so the reply stays the member's last message
        fs.writeFileSync(nodePath.join(dir, 'replies.json'), JSON.stringify([{ text: REPLY, tool: { name: 'shell', command, run: true } }, { when: 'tasks available', text: REPLY }]));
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
        const folder = nodePath.join(await ev(`String(document.body.dataset.coralRoot || '')`), 'coral-home', 'codex-mock-team'); // the one place a launch makes a folder
        const body = { board_name: 'codex-mock-team', working_dir: folder, create_dir: true, agent_type: 'codex', agents: [{ name: 'Orchestrator', agent_type: 'codex', permission_mode: 'default', flags: ['--permission-mode', 'acceptEdits'], prompt: 'Say hello and ask me which stack to use.' }] };
        const reply = await ev(`fetch('/api/sessions/launch-team', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(${JSON.stringify(body)}) }).then(r => r.json())`);
        check(reply && reply.ok, 'the Codex team launched: ' + JSON.stringify(reply).slice(0, 300));
        started = await ev(`fetch('/api/sessions/live').then(r => r.json()).then(l => (Array.isArray(l) ? l : l.sessions || []).filter(s => s.board_label === 'codex-mock-team').map(s => ({ name: s.name, id: s.session_id, type: s.agent_type, board: s.board_project })))`);
        await waitFor(`fetch('/api/sessions/live').then(r => r.json()).then(l => JSON.stringify(l).includes(${JSON.stringify(REPLY)}))`, 'the first reply in /api/sessions/live', 40000).catch(() => check(false, 'the first reply never reached /api/sessions/live'));
        // the reply shows up first; the turn's end and the model come from the rollout a moment later (CPU x4: 3 of 10 runs read them too early), so wait for them, then read
        const readMine = async () => { const live = await ev(`fetch('/api/sessions/live').then(r => r.json())`); return (Array.isArray(live) ? live : live.sessions || []).find(x => x.session_id === started[0]?.id) || {}; };
        await waitFor(`fetch('/api/sessions/live').then(r => r.json()).then(l => (Array.isArray(l) ? l : l.sessions || []).some(x => x.session_id === ${JSON.stringify(started[0]?.id)} && x.awaiting_user === true && x.model_source === 'transcript'))`, 'its turn has ended and its model is read from the rollout', 20000).catch(() => {});
        const mine = await readMine();
        check(mine.agent_type === 'codex' && mine.last_message?.role === 'assistant' && mine.last_message.text === REPLY, 'the first reply is the member\'s last message in /api/sessions/live: ' + JSON.stringify(mine.last_message));
        check(mine.awaiting_user === true && mine.model_source === 'transcript' && mine.model === 'gpt-5-codex', 'its turn has ended (awaiting the person) and its model is read from the rollout: ' + JSON.stringify([mine.awaiting_user, mine.model_source, mine.model]));
        await waitFor(`fetch('/api/needs-you').then(r => r.json()).then(d => d.items.some(i => i.kind === 'question' && i.line.includes(${JSON.stringify(QUESTION)})) && d.items.some(i => i.kind === 'review'))`, 'the question and the review file in Needs you', 20000).catch(async e => { check(false, 'Needs you: ' + JSON.stringify(await ev(`fetch('/api/needs-you').then(r => r.json())`)).slice(0, 600)); });
        check(await ev(`fetch('/api/board/tasks').then(r => r.json()).then(t => JSON.stringify(t).includes(${JSON.stringify(TASK)}))`), 'the task the stand-in created is on the board');
    } finally {
        try { if (typeof mockPath === 'string') await ev(`fetch('/api/settings', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ cli_path_codex: ${JSON.stringify(mockPath)} }) }).then(r => r.ok)`); } catch (e) {}
        for (const a of started) { try { await ev(`fetch('/api/sessions/live/' + encodeURIComponent(${JSON.stringify(a.name)}) + '/kill', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ agent_type: ${JSON.stringify(a.type)}, session_id: ${JSON.stringify(a.id)} }) }).then(r => r.status)`); } catch (e) {} }
        await removeBoards(ev, [started[0]?.board]); await removeTeams(ev, [started[0]?.board]);
        await settingsGuard.restore();
        client.close();
    }
    assert.equal(found.length, 0, '\n' + found.join('\n'));
    console.log('codex_mock_agent: ok');
})().catch(e => { console.error(e); process.exit(1); });
