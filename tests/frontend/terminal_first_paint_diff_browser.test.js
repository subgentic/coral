// Task #26417: a terminal opened on a long-running TUI paints the whole current screen at once. An agent that redraws only the lines that changed (Claude Code's permission prompt, then a ticking
// status line) leaves a replay tail with no copy of the rest of the screen once its output passes the replay size: the first paint showed the prompt half drawn (options missing) until the app redrew.
// Stand-in agent on a real tmux pane (helpers/stand_in_agent.js): the prompt is drawn once, then 400 KB of status-line updates follow; the viewer's first screen must equal tmux's own (capture-pane).
'use strict';
const { viewModeJs } = require('./helpers/live_view_mode');
const assert = require('node:assert/strict');
require('./helpers/requires_tmux')('terminal_first_paint_diff_browser');
const fs = require('node:fs'), path = require('node:path');
const { execFileSync } = require('./helpers/child_process');
const { connect } = require('./agent_view_harness');
const { launchStandIn } = require('./helpers/stand_in_agent');
const BASE = require('./test_base').BASE, SOCK = process.env.CORAL_TEST_TMUX_SOCKET;
assert.ok(SOCK && !SOCK.includes('/.coral/'));
const tmux = (...args) => execFileSync('tmux', ['-S', SOCK, ...args], { encoding: 'utf8', env: { ...process.env, TMUX: '', TMUX_PANE: '' } });
const key = fs.readFileSync(path.join(process.env.CORAL_TEST_DATA_DIR, 'api_key'), 'utf8').trim();
const api = async (method, route, body) => { const r = await fetch(BASE + route, { method, headers: { Authorization: 'Bearer ' + key, 'Content-Type': 'application/json' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }); return { status: r.status, data: await r.json().catch(() => ({})) }; };

(async () => {
    const { client, Page, Emulation, ev, waitFor } = await connect(); let agent;
    try {
        agent = await launchStandIn(api, { displayName: 'First paint TUI' }); assert.ok(agent.token, agent.diag);
        tmux('resize-window', '-t', `=${agent.name}:`, '-x', '120', '-y', '40');
        const program = path.join(path.dirname((await api('GET', '/api/settings')).data.settings.cli_path_claude), 'diffscreen.js');
        fs.writeFileSync(program, `const w = s => process.stdout.write(s);
let n = 0, status = () => w('\\x1b[20;1H\\x1b[2Kstatus tick ' + String(n).padStart(5, '0') + ' ' + 'x'.repeat(40));
const draw = () => w('\\x1b[2J\\x1b[5;1HDo you want to proceed?\\x1b[7;1H> 1. Yes\\x1b[8;1H  2. Yes, and don\\'t ask again\\x1b[9;1H  3. No, and tell Claude what to do differently\\x1b[10;1H  4. Cancel\\x1b[12;1HEsc to cancel');
process.on('SIGWINCH', () => { draw(); status(); w('\\x1b[22;1HSTREAM_DONE'); }); // an app that repaints its whole screen on a resize (Node, Ink)
draw();
for (n = 0; n < 6000; n++) status();
w('\\x1b[22;1HSTREAM_DONE');
setInterval(() => {}, 1000);`);
        await Page.enable(); await Emulation.setDeviceMetricsOverride({ width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
        await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired();
        await waitFor(`typeof selectLiveSession==='function'`, 'dashboard');
        await ev(`(async () => { await ${viewModeJs('terminal')};selectLiveSession(${JSON.stringify(agent.name)},'claude',${JSON.stringify(agent.sid)},'local'); return true; })()`);
        await ev(`import((window.__coralStatic||'/static/')+'state.js').then(m=>{m.state.currentSession.hubReadOnly=true;return true})`); // a viewer that only watches: the pane keeps its size
        // The first connection fits this window and resizes the pane (to something other than 120x40) a moment after it opens: let that land before the pane is put back, or it would land after.
        for (let i = 0; i < 150 && tmux('display-message', '-p', '-t', `=${agent.name}:0.0`, '#{pane_width}x#{pane_height}').trim() === '120x40'; i++) await new Promise(r => setTimeout(r, 100)); // sleep-ok: waiting for the server to apply the first connection's resize, no event
        await ev(`window.disconnectTerminalWs();true`);
        // The first connection (before the viewer was marked read-only) may have fitted and resized the pane: put it back, then run the stand-in, so its stream and the replay cut start from the 120x40 pane and no connected window can change it (task #26553).
        tmux('resize-window', '-t', `=${agent.name}:`, '-x', '120', '-y', '40');
        tmux('respawn-pane', '-k', '-t', `=${agent.name}:0.0`, process.execPath + ' ' + program);
        await waitFor(`true`, 'page', 1000).catch(() => {});
        const done = () => tmux('capture-pane', '-p', '-t', `=${agent.name}:0.0`).includes('STREAM_DONE');
        for (let i = 0; i < 100 && !done(); i++) await new Promise(r => setTimeout(r, 100)); // sleep-ok: waiting for the stand-in program to finish writing, no event
        assert.ok(done(), 'the stand-in finished its stream');
        await ev(`window.connectTerminalWs(${JSON.stringify(agent.name)},'claude',${JSON.stringify(agent.sid)},'local');true`);
        const mod = `(window.__coralStatic||'/static/')+'xterm_renderer.js'`;
        await waitFor(`import(${mod}).then(m=>m.isTerminalWsOpen()&&m.getTerminal()?.cols===120&&m.getTerminal()?.rows===40)`, 'pane dimensions', 15000);
        const grab = `(async()=>{const t=(await import(${mod})).getTerminal();await new Promise(r=>t.write('',r));return Array.from({length:40},(_,i)=>t.buffer.active.getLine(t.buffer.active.baseY+i)?.translateToString(true)||'')})()`;
        const trim = rows => rows.map(l => l.replace(/\s+$/, ''));
        const paneRows = () => tmux('capture-pane', '-p', '-t', `=${agent.name}:0.0`).split('\n').slice(0, 40).map(l => l.replace(/\s+$/, ''));
        assert.ok(paneRows()[8].includes('3. No'), 'fixture: the options are on the real screen');
        // The replay is a tail with only the status line in it; the server asks the app to paint again (SIGWINCH, no resize), so the whole screen arrives within moments, with no key typed.
        let rows = [];
        await waitFor(`${grab}.then(r => { window.__rows = r; return r[8].includes('3. No') })`, 'the whole screen painted without a key', 8000)
            .catch(() => {}); rows = await ev('window.__rows');
        // The app's repaint (SIGWINCH) also ticks its status line once more, so the pane is read after the viewer has painted, not before.
        assert.deepEqual(trim(rows), paneRows(), 'the painted screen must equal the pane (the options are there)');
        assert.equal(tmux('display-message', '-p', '-t', `=${agent.name}:0.0`, '#{pane_width}x#{pane_height}').trim(), '120x40', 'no lasting size change for the other viewers');
        console.log('terminal_first_paint_diff_browser: ok');
    } finally { await client.close(); if (agent) await agent.stop(); }
})().catch(e => { console.error(e); process.exitCode = 1; });
