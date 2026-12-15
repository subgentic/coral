// Task #26603: a Claude agent's terminal rendered garbled (scattered characters, broken rules, the "Interrupted" panel in pieces) for a design partner.
// A stand-in agent (helpers/stand_in_agent.js) runs a program that draws the way Claude Code does: a transcript, then a frame at the bottom (rule, prompt, rule, status) that it
// updates with relative cursor moves and changed cells only, a full repaint on SIGWINCH, and the Interrupted panel on Esc. While it streams, the viewer connects, the window resizes,
// the view switches to chat and back, the socket drops and comes back, and the agent is interrupted; after each, the program pauses and writes the screen it has drawn (its own
// lines, wrapped at its terminal's size), and the viewer's screen must equal it. Runs on pty (the default). On tmux a line can land twice after a reconnect (the backend follow-up to
// task #26603); that follow-up adds this suite to CROSS_SUITES, where tmux's own screen is checked too.
'use strict';
const assert = require('node:assert/strict');
if (process.platform === 'win32') { console.log('terminal_redraw_garble_browser: SKIPPED, the stand-in program is a POSIX one'); process.exit(0); }
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const { execFileSync } = require('./helpers/child_process');
const { connect } = require('./agent_view_harness');
const { launchStandIn } = require('./helpers/stand_in_agent');
const BASE = require('./test_base').BASE, SOCK = process.env.CORAL_TEST_TMUX_SOCKET;
const key = fs.readFileSync(path.join(process.env.CORAL_TEST_DATA_DIR, 'api_key'), 'utf8').trim();
const api = async (method, route, body) => { const r = await fetch(BASE + route, { method, headers: { Authorization: 'Bearer ' + key, 'Content-Type': 'application/json' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }); return { status: r.status, data: await r.json().catch(() => ({})) }; };

// The program: Claude Code's inline renderer in miniature. Every 15 ms a tick changes two cells of the frame (relative moves from the cursor, which sits at the end of the status
// line), every 20 ticks a transcript line goes in above the frame (erase the frame, print the line, draw the frame again). SIGUSR1 pauses (and writes the screen it drew to
// expect.json), SIGUSR2 resumes (two signals, since two of one kind sent close together arrive as one); SIGWINCH repaints at the new size; Esc shows the Interrupted panel. Bytes that land twice, cut, or at another size leave cells it never drew.
const PROGRAM = DIR => `const fs = require('fs'), w = s => process.stdout.write(s);
const cols = () => process.stdout.columns || 80, rows = () => process.stdout.rows || 24;
const spin = ['·', '✢', '*', '✶', '✻', '✽'];
let tick = 0, paused = false, interrupted = false, frameH = 0, said = 0, seq = 0, shown = [];
const log = [];
const pad = n => String(n).padStart(5, '0');
const status = () => interrupted ? '' : '✻ Working… (' + pad(tick) + ' s · ↑ ' + pad((tick * 37) % 99999) + ' tokens · esc to interrupt)';
// the changed cells only, as Claude Code's renderer writes them: the spinner two rows up, then the two numbers on the status line (the cursor sits at its end)
const step = () => { tick++; w('\\x1b[2A\\r\\x1b[2C' + spin[tick % spin.length] + '\\x1b[2B\\r\\x1b[12C' + pad(tick) + '\\x1b[7C' + pad((tick * 37) % 99999) + '\\r\\x1b[' + (status().length) + 'C'); };
const frame = () => [ '─'.repeat(cols()), interrupted ? '  ⎿  Interrupted · What should Claude do instead?' : '> ' + spin[tick % spin.length], '─'.repeat(cols()), status() ];
const erase = () => { if (frameH) w((frameH > 1 ? '\\x1b[' + (frameH - 1) + 'A' : '') + '\\r\\x1b[J'); frameH = 0; };
const draw = () => { const f = frame(); w(f.map(l => '\\x1b[2K' + l).join('\\r\\n')); frameH = f.length; };
const say = t => { erase(); log.push(t); shown.push(t); w(t + '\\r\\n'); draw(); fs.writeFileSync(${JSON.stringify(DIR)} + '/said', String(said)); };
const repaint = () => { w('\\x1b[2J\\x1b[3J\\x1b[H'); frameH = 0; shown = log.slice(-200); for (const l of shown) w(l + '\\r\\n'); draw(); };
// the screen it drew: every line since the last repaint, wrapped at the width, then the frame; the last rows of that (or all of it, from the top, when it is shorter)
const expected = () => { const c = cols(), out = []; for (const l of shown) { const ch = [...l]; for (let i = 0; i < ch.length; i += c) out.push(ch.slice(i, i + c).join('')); } out.push(...frame());
    const r = rows(), screen = out.length > r ? out.slice(-r) : out.concat(Array(r - out.length).fill('')); return { size: c + 'x' + r, rows: screen.map(l => l.replace(/\\s+$/, '')) }; };
let lastSize = '';
for (let i = 0; i < 30; i++) log.push('● Checked webhook_dispatch.go line ' + i + ': keeps its own 6-attempt policy, so capping DefaultRetryPolicy at 4 only affects sync');
repaint(); lastSize = cols() + 'x' + rows();
setInterval(() => {
    if (paused || interrupted) return;
    step();
    if (tick % 20 === 0) say('● Step ' + (++said) + ': go test ./internal/queue/... ' + 'ok '.repeat(10));
}, 15);
process.on('SIGUSR2', () => { paused = false; });
process.on('SIGUSR1', () => { paused = true; fs.writeFileSync(${JSON.stringify(DIR)} + '/expect.json', JSON.stringify({ seq: ++seq, interrupted, ...expected() })); });
process.on('SIGWINCH', () => { const now = cols() + 'x' + rows(); if (now !== lastSize) { lastSize = now; repaint(); } });
fs.writeFileSync(${JSON.stringify(DIR)} + '/pid', String(process.pid));
process.stdin.setRawMode && process.stdin.setRawMode(true);
process.stdin.on('data', d => {
    if (d.includes(0x1b) && !interrupted) { interrupted = true; erase(); draw(); }
    // B: a long turn, 12,000 ticks with no new line, so the replay the server keeps (256 KB) holds only changed cells, no copy of the screen under them (the report's bottom row: digits alone)
    if (d.includes(0x42)) { for (let i = 0; i < 12000; i++) step(); w('\\x1b[s\\x1b[u'); fs.writeFileSync(${JSON.stringify(DIR)} + '/burst', String(tick)); }
});
process.stdin.resume();`;

(async () => {
    const { client, Page, Emulation, ev, waitFor } = await connect(); let agent;
    const problems = [];
    const DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'coral-redraw-'));
    try {
        fs.writeFileSync(path.join(DIR, 'claude_redraw.js'), PROGRAM(DIR));
        agent = await launchStandIn(api, { displayName: 'Redraw TUI', run: `'${process.execPath}' '${path.join(DIR, 'claude_redraw.js')}'` });
        assert.ok(agent.token, agent.diag);
        await Page.enable();
        const size = (width, height) => Emulation.setDeviceMetricsOverride({ width, height, deviceScaleFactor: 1, mobile: false });
        await size(1280, 900);
        await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired();
        await waitFor(`typeof selectLiveSession==='function'`, 'dashboard');
        for (let i = 0; i < 100 && !fs.existsSync(path.join(DIR, 'pid')); i++) await ev(`new Promise(r => setTimeout(r, 100))`); // sleep-ok: the program starts in the agent's terminal, a file it writes is the only sign
        const pid = Number(fs.readFileSync(path.join(DIR, 'pid'), 'utf8'));
        const mod = `(window.__coralStatic||'/static/')+'xterm_renderer.js'`;
        const tmuxPane = SOCK && (() => { try { execFileSync('tmux', ['-S', SOCK, 'has-session', '-t', `=${agent.name}`], { env: { ...process.env, TMUX: '', TMUX_PANE: '' } }); return true; } catch { return false; } })() ? () => execFileSync('tmux', ['-S', SOCK, 'capture-pane', '-p', '-t', `=${agent.name}:0.0`], { encoding: 'utf8', env: { ...process.env, TMUX: '', TMUX_PANE: '' } }).split('\n').map(l => l.replace(/\s+$/, '')) : null;
        const grab = `(async()=>{const t=(await import(${mod})).getTerminal();await new Promise(r=>t.write('',r));const b=t.buffer.active;const at=y=>Array.from({length:t.rows},(_,i)=>b.getLine(y+i)?.translateToString(true).replace(/\\s+$/,'')||'');return{size:t.cols+'x'+t.rows,rows:at(b.viewportY),bottom:at(b.baseY),viewportY:b.viewportY,baseY:b.baseY,length:b.length}})()`;
        let seq = 0;
        // pause the program, let the stream drain, then the viewer's screen must equal the one the program drew (same size, same rows)
        const check = async what => {
            process.kill(pid, 'SIGUSR1'); seq++;
            let want = null;
            for (let i = 0; i < 100; i++) { try { want = JSON.parse(fs.readFileSync(path.join(DIR, 'expect.json'), 'utf8')); } catch { want = null; } if (want && want.seq === seq) break; await ev(`new Promise(r => setTimeout(r, 20))`); } // sleep-ok: the program writes its screen to a file on the signal
            let got = null, ok = false;
            for (let i = 0; i < 60; i++) { got = await ev(grab); if ((ok = got.size === want.size && got.rows.every((r, k) => r === want.rows[k]))) break; await ev(`new Promise(r => setTimeout(r, 50))`); } // sleep-ok: the stream drains into the viewer; nothing says when the last byte is drawn
            if (process.env.CORAL_SCREENSHOT_DIR) { fs.mkdirSync(process.env.CORAL_SCREENSHOT_DIR, { recursive: true }); fs.writeFileSync(path.join(process.env.CORAL_SCREENSHOT_DIR, `terminal-garble-${seq}-${what.replace(/[^a-z0-9]+/gi, '-')}.png`), Buffer.from((await Page.captureScreenshot({ format: 'png' })).data, 'base64')); }
            if (!ok) {
                const diff = got.rows.map((r, k) => r === want.rows[k] ? null : `    row ${k}: viewer ${JSON.stringify(r)}\n            drawn  ${JSON.stringify(want.rows[k])}`).filter(Boolean);
                const bottomSame = got.bottom.every((r, k) => r === want.rows[k]);
                problems.push(`${what}: viewer ${got.size}, program ${want.size} (expect #${want.seq} of ${seq}, interrupted ${want.interrupted}); viewport at ${got.viewportY}, bottom at ${got.baseY}, ${got.length} lines, the bottom screen ${bottomSame ? 'is' : 'is NOT'} right; ${diff.length} rows differ:\n${[...diff.slice(0, 3), '    ...', ...diff.slice(-4)].join('\n')}`);
            }
            if (tmuxPane) { const p = tmuxPane().slice(0, want.rows.length); const bad = want.rows.map((r, k) => r === p[k] ? null : `row ${k}: tmux ${JSON.stringify(p[k])} drawn ${JSON.stringify(r)}`).filter(Boolean); if (bad.length) problems.push(`${what}: (fixture) tmux's screen is not what the program drew: ${bad.slice(0, 3).join('; ')}`); }
            process.kill(pid, 'SIGUSR2');
            return ok;
        };
        // the stand-in streams for a while (two more transcript lines and some 40 ticks of changed cells): what arrives in that time is the thing under test
        const said = () => { try { return Number(fs.readFileSync(path.join(DIR, 'said'), 'utf8')) || 0; } catch { return 0; } };
        const streaming = async () => { const from = said(); for (let i = 0; i < 400 && said() < from + 2; i++) await ev(`new Promise(r => setTimeout(r, 20))`); assert.ok(said() >= from + 2, 'fixture: the program kept streaming'); };
        // the viewer's buffer has not changed for 600 ms: past the dashboard's 500 ms of following the bottom after a connect (xterm_renderer.js _needsScrollToBottom)
        const quiet = () => require('./helpers/wait').bind(ev).waitStable(`import(${mod}).then(m => { const t = m.getTerminal(), b = t.buffer.active; return [b.length, b.baseY, b.getLine(b.length - 1)?.translateToString(true), b.getLine(b.length - 2)?.translateToString(true)]; })`, 'the stream went quiet', 600, { timeout: 8000 });

        // 1. connect while it streams
        await ev(`setLiveViewMode('terminal');selectLiveSession(${JSON.stringify(agent.name)},'claude',${JSON.stringify(agent.sid)},'local');true`);
        await waitFor(`import(${mod}).then(m=>m.isTerminalWsOpen())`, 'terminal open', 15000);
        await streaming(); await check('connect while streaming');
        // a long turn while the terminal is open, then chat and back: the replay is cut and holds changed cells only
        await ev(`import(${mod}).then(m=>{m.sendTerminalInputWs('B');return true})`);
        for (let i = 0; i < 200 && !fs.existsSync(path.join(DIR, 'burst')); i++) await ev(`new Promise(r => setTimeout(r, 50))`); // sleep-ok: the program writes a file when its burst is out
        assert.ok(fs.existsSync(path.join(DIR, 'burst')), 'fixture: the program ran its long turn');
        await check('a long turn, watched');
        await ev(`setLiveViewMode('chat');true`); await streaming();
        await ev(`setLiveViewMode('terminal');true`);
        await waitFor(`import(${mod}).then(m=>m.isTerminalWsOpen())`, 'terminal open after the long turn', 15000);
        await streaming(); await check('chat and back after a long turn');
        // 2. the window resizes while it streams
        await size(1000, 760); await streaming(); await check('window narrower');
        await size(1280, 900); await streaming(); await check('window wider');
        // 3. chat and back
        await ev(`setLiveViewMode('chat');true`); await streaming();
        await ev(`setLiveViewMode('terminal');true`);
        await waitFor(`import(${mod}).then(m=>m.isTerminalWsOpen())`, 'terminal open again', 15000);
        await streaming(); await check('chat and back');
        // 3b. back from chat with the agent quiet, the page hands xterm a scroll event at the hidden container's position, 0, the top of the scrollback (Chrome sends one when a
        // layout clamps it): a view that followed the bottom stays at the bottom (task #26603). The program is paused, so nothing new arrives to scroll it back by chance.
        await streaming(); // it streams again: the last check's resume is in (a resume and a pause sent close together arrive in signal order, the pause first)
        process.kill(pid, 'SIGUSR1'); seq++;
        for (let i = 0; i < 100; i++) { try { if (JSON.parse(fs.readFileSync(path.join(DIR, 'expect.json'), 'utf8')).seq === seq) break; } catch {} await ev(`new Promise(r => setTimeout(r, 20))`); }
        await ev(`setLiveViewMode('chat');true`);
        await ev(`setLiveViewMode('terminal');true`);
        await waitFor(`import(${mod}).then(m=>m.isTerminalWsOpen())`, 'terminal open, the agent quiet', 15000);
        await quiet();
        await ev(`(() => { const v = document.querySelector('.xterm-viewport'); v.scrollTop = 0; v.dispatchEvent(new Event('scroll')); return true; })()`);
        await check('back from chat with the agent quiet, then a scroll event at the top');
        // 4. the socket drops and comes back
        await ev(`import(${mod}).then(m=>{m.disconnectTerminalWs();return true})`); await streaming();
        await ev(`import(${mod}).then(m=>{m.connectTerminalWs(${JSON.stringify(agent.name)},'claude',${JSON.stringify(agent.sid)},'local');return true})`);
        await waitFor(`import(${mod}).then(m=>m.isTerminalWsOpen())`, 'terminal reconnected', 15000);
        await streaming(); await check('reconnect');
        // 5. interrupt: Esc, the panel replaces the status
        await ev(`import(${mod}).then(m=>{m.sendTerminalInputWs('\\x1b');return true})`);
        await waitFor(`import(${mod}).then(m=>m.terminalScreenText().includes('Interrupted'))`, 'the program got the Esc (it drew the panel)', 8000);
        await check('interrupt');
        await ev(`setLiveViewMode('chat');true`); await ev(`setLiveViewMode('terminal');true`);
        await waitFor(`import(${mod}).then(m=>m.isTerminalWsOpen())`, 'terminal open after interrupt', 15000);
        await check('reopen after the interrupt');
        assert.deepEqual(problems, [], 'the terminal must show what the pane shows:\n' + problems.join('\n'));
        console.log('terminal_redraw_garble_browser: ok');
    } finally { await client.close(); if (agent) await agent.stop(); fs.rmSync(DIR, { recursive: true, force: true }); }
})().catch(e => { console.error(e); process.exitCode = 1; });
