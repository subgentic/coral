// Shift+Enter in the terminal view is a new line for an agent CLI, not a submit (task #25904).
// xterm sends the same CR for Shift+Enter as for Enter. For a Claude, Codex or Gemini session the viewer sends a line feed
// (Ctrl+J, the new-line key of each CLI's input); Enter is still CR; Ctrl+Shift+Enter still leaves the terminal and sends
// nothing; a plain terminal keeps CR for both. Real isolated server, a shell session (no live agent): the page is told the
// session's agent type, which is all the key handler reads. The terminal socket is wrapped only to record the frames it sends.
// Expects CORAL_TEST_URL + CDP_PORT from the runner. Exit 0 / 1.
'use strict';

const CDP = require('./helpers/cdp');
const BASE = require('./test_base').BASE;
const CDP_PORT = parseInt(process.env.CDP_PORT || '9222', 10);

const results = [];
function check(label, cond, detail) {
    const v = cond ? 'PASS' : 'FAIL';
    results.push(v);
    console.log(`[${v}] ${label}${detail !== undefined ? ' — ' + detail : ''}`);
}

async function httpJson(method, path, body) {
    const r = await fetch(BASE + path, { method, headers: { 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
    let data = null; try { data = await r.json(); } catch { /* no body */ }
    return { status: r.status, data };
}

// The session is a shell: the socket asks the server for it as a terminal whatever type the page was told, so the server takes it.
const WRAP = `(function(){ const Real = window.WebSocket; window.__sent = [];
  function W(u, p) { u = /\\/ws\\/terminal/.test(String(u)) ? String(u).replace(/agent_type=(claude|codex|gemini)/, 'agent_type=terminal') : u; const s = p === undefined ? new Real(u) : new Real(u, p);
    if (!/\\/ws\\/terminal/.test(String(u))) return s;
    const send = s.send.bind(s);
    s.send = d => { let m = null; try { m = JSON.parse(d); } catch {} window.__sent.push(m || { raw: String(d) }); return send(d); };
    return s; }
  W.prototype = Real.prototype; W.CONNECTING = 0; W.OPEN = 1; W.CLOSING = 2; W.CLOSED = 3; window.WebSocket = W; })();`;

async function run() {
    const launched = [];
    const client = await CDP({ port: CDP_PORT });
    const { Page, Runtime, Input } = client;
    await Promise.all([Page.enable(), Runtime.enable()]);
    await Page.addScriptToEvaluateOnNewDocument({ source: WRAP });
    const ev = async (x) => { const r = await Runtime.evaluate({ expression: x, awaitPromise: true, returnByValue: true }); if (r.exceptionDetails) throw new Error('page eval: ' + JSON.stringify(r.exceptionDetails).slice(0, 300)); return r.result.value; };
    const { waitFor, coralReady } = require('./helpers/wait').bind(ev);
    const until = (expression, what, timeout = 8000) => waitFor(expression, what, { soft: true, timeout });
    const XT = `(await import((window.__coralStatic||'/static/')+'xterm_renderer.js'))`;
    const inputs = () => ev(`window.__sent.filter(m => m.type === 'terminal_input').map(m => m.data).join('')`);
    const key = async (type, extra = {}) => {
        const k = { key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, ...extra };
        await Input.dispatchKeyEvent({ type: 'rawKeyDown', ...k });
        await Input.dispatchKeyEvent({ type: 'keyUp', ...k });
    };
    try {
        await Page.navigate({ url: BASE + '/' });
        await coralReady();
        const r = await httpJson('POST', '/api/sessions/launch', { working_dir: require('node:os').tmpdir(), agent_type: 'terminal', display_name: 'qa-shift-enter' });
        if (!r.data || !r.data.session_id) throw new Error(`launch: ${r.status} ${JSON.stringify(r.data)}`);
        const s = r.data; launched.push(s);
        await until(`(window._coralGetLiveSessions ? window._coralGetLiveSessions() : []).some(x => x.session_id === ${JSON.stringify(s.session_id)})`, 'the session listed');
        // Shift is modifier bit 8 in CDP's dispatchKeyEvent; Ctrl is 2.
        const SHIFT = 8, CTRL = 2;
        // The shell session is opened as a terminal (that builds the view); each round then reconnects its socket under the agent type under test.
        await ev(`window.selectLiveSession(${JSON.stringify(s.session_name)}, 'terminal', ${JSON.stringify(s.session_id)}, ''); true`);
        await until(`(async () => { const t = ${XT}.getTerminal(); return !!t && !!t.textarea; })()`, 'the terminal');
        const as = type => ev(`(async () => { const x = ${XT}; (await import((window.__coralStatic||'/static/')+'state.js')).state.currentSession.agent_type = ${JSON.stringify(type)}; x.disconnectTerminalWs(); x.connectTerminalWs(${JSON.stringify(s.session_name)}, ${JSON.stringify(type)}, ${JSON.stringify(s.session_id)}, 'local'); return true; })()`);
        for (const [type, shiftEnter] of [['claude', '\n'], ['codex', '\n'], ['gemini', '\n'], ['terminal', '\r']]) {
            await as(type);
            await until(`(async () => ${XT}.sendTerminalInputWs(''))()`, `the terminal socket open (${type})`);
            await ev(`(async () => { ${XT}.getTerminal().focus(); window.__sent = []; return true; })()`);
            await key('', { modifiers: SHIFT });
            await until(`window.__sent.some(m => m.type === 'terminal_input')`, `Shift+Enter sent (${type})`, 4000);
            check(`${type}: Shift+Enter sends ${JSON.stringify(shiftEnter)}`, (await inputs()) === shiftEnter, JSON.stringify(await inputs()));
            await ev(`window.__sent = []; true`);
            await key('', {});
            await until(`window.__sent.some(m => m.type === 'terminal_input')`, `Enter sent (${type})`, 4000);
            check(`${type}: Enter still sends CR`, (await inputs()) === '\r', JSON.stringify(await inputs()));
        }
        // Ctrl+Shift+Enter leaves the terminal and sends nothing (the agent-typed session is a plain one again here, so test it on claude).
        await as('claude');
        await until(`(async () => ${XT}.sendTerminalInputWs(''))()`, 'the terminal socket open (claude again)');
        await ev(`(async () => { ${XT}.getTerminal().focus(); window.__sent = []; return true; })()`);
        await key('', { modifiers: SHIFT | CTRL });
        await until(`(async () => document.activeElement !== ${XT}.getTerminal().textarea)()`, 'the terminal let go', 4000);
        const left = await ev(`(async () => document.activeElement !== ${XT}.getTerminal().textarea)()`);
        check('Ctrl+Shift+Enter still leaves the terminal', left === true);
        check('and sends nothing', (await inputs()) === '', JSON.stringify(await inputs()));
    } catch (e) {
        check('the test ran', false, e.stack || String(e));
    } finally {
        for (const s of launched) await httpJson('POST', `/api/sessions/live/${encodeURIComponent(s.session_name)}/kill`, { agent_type: 'terminal', session_id: s.session_id }).catch(() => {});
        await client.close();
    }
    const failed = results.filter(r => r === 'FAIL').length;
    console.log(`\n${results.length - failed}/${results.length} passed`);
    process.exit(failed ? 1 : 0);
}

run().catch(err => { console.error(err); process.exit(1); });
