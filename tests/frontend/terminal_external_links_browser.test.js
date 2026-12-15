// Task #26677: in the app window every link a terminal shows opens in the system browser: a plain https address, one that wraps across rows, and an OSC 8 hyperlink (also wrapped) each hand
// their address to the page-facing _coralOpenExternal through the app's own window.open shim (read from cmd/coral-app/links.go as it is), never to the webview, with no confirm() box; an OSC 8
// link to javascript:, file: or data: is no link at all. An OSC 8 link shows the address it really points to near the pointer (task #26681); with no hover (the 390 pass emulates hover: none) the first tap shows it and the second opens. 1280 and 390. Real isolated server, a real terminal agent, a real mouse. No app window is launched.
// Expects CORAL_TEST_URL + CDP_PORT from the runner. Exit 0 / 1.
'use strict';

const fs = require('node:fs');
const path = require('node:path');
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

async function run() {
    const launched = [];
    const client = await CDP({ port: CDP_PORT });
    const { Page, Runtime, Input, Emulation } = client;
    await Promise.all([Page.enable(), Runtime.enable()]);
    const ev = async (x) => { const r = await Runtime.evaluate({ expression: x, awaitPromise: true, returnByValue: true }); if (r.exceptionDetails) throw new Error('page eval: ' + JSON.stringify(r.exceptionDetails).slice(0, 300)); return r.result.value; };
    const { waitFor, waitStable, nextFrame, coralReady } = require('./helpers/wait').bind(ev);
    const until = (expression, what, timeout = 8000) => waitFor(expression, what, { soft: true, timeout });
    const XT = `(await import((window.__coralStatic||'/static/')+'xterm_renderer.js'))`;
    const output = s => ev(`(async () => { const t = ${XT}.getTerminal(); await new Promise(r => t.write(${JSON.stringify(s)}, r)); return true; })()`);
    // the page's coordinates of terminal cell (col, row), both 1-based, and the viewport row of the last written line
    const cell = (c, r) => ev(`(async () => { const t = ${XT}.getTerminal(), box = document.querySelector('.xterm-screen').getBoundingClientRect();
        return { x: box.left + (${c} - 0.5) * box.width / t.cols, y: box.top + (${r} - 0.5) * box.height / t.rows }; })()`);
    const where = needle => ev(`(async () => { const t = ${XT}.getTerminal(), b = t.buffer.active; for (let y = 0; y < t.rows; y++) { const l = b.getLine(b.viewportY + y); if (!l) continue; const i = l.translateToString(false).indexOf(${JSON.stringify(needle)}); if (i >= 0) return { col: i + 1, row: y + 1 }; } return null; })()`);
    const shoot = async n => { const d = process.env.CORAL_SCREENSHOT_DIR; if (d) { require('node:fs').mkdirSync(d, { recursive: true }); require('node:fs').writeFileSync(`${d}/${n}.png`, Buffer.from((await Page.captureScreenshot({ format: 'png' })).data, 'base64')); } };
    // move over the cell, wait for xterm to have found a link under the mouse (its pointer cursor class; a lookalike never gets one, so that wait is short), then press and release
    const click = async (x, y, expectLink = true, shot = '', beforePress = null) => {
        await Input.dispatchMouseEvent({ type: 'mouseMoved', x: 3, y: 3 }); // off the terminal first: a pointer class left by an earlier hover must not stand for this one
        await until(`document.querySelectorAll('.xterm-cursor-pointer').length === 0`, 'the earlier hover is gone', 3000);
        await Input.dispatchMouseEvent({ type: 'mouseMoved', x, y }); await Input.dispatchMouseEvent({ type: 'mouseMoved', x: x + 1, y });
        if (expectLink) await until(`document.querySelectorAll('.xterm-cursor-pointer').length > 0`, 'xterm found a link under the mouse', 3000);
        else await waitStable(`document.querySelectorAll('.xterm-cursor-pointer').length`, 'the hover to stay quiet (no link may appear)', 300);
        if (shot) await shoot(shot + '-hover');
        if (beforePress) await beforePress();
        await Input.dispatchMouseEvent({ type: 'mousePressed', x, y, button: 'left', buttons: 1, clickCount: 1 }); await Input.dispatchMouseEvent({ type: 'mouseReleased', x, y, button: 'left', buttons: 0, clickCount: 1 });
    };
    const APP_SCRIPT = /const linkInterceptScript = `([\s\S]*?)`/.exec(fs.readFileSync(path.join(__dirname, '..', '..', 'coral-go', 'cmd', 'coral-app', 'links.go'), 'utf8'))[1];
    // what the webview has before the app's script: a window.open that records (the real one drops a script's call), the app's script, a recording stand-in for the page-facing shim, a recording confirm()
    const WEBVIEW = `window.__webview = []; window.__ext = []; window.__confirm = 0; window.open = function(u, t) { window.__webview.push(String(u) + ' ' + String(t)); return null; };\n${APP_SCRIPT}\nwindow._coralOpenExternal = u => { window.__ext.push(String(u)); }; window.confirm = () => { window.__confirm++; return true; };`;
    const went = () => ev(`JSON.stringify({ ext: window.__ext, webview: window.__webview, confirm: window.__confirm, pwn: window.__pwn || 0 })`);
    const nothing = async what => { await waitStable(`window.__ext.length + ':' + window.__webview.length + ':' + window.__confirm`, `nothing to happen after ${what}`, 300); const w = JSON.parse(await went()); check(`${what} opens nothing`, w.ext.length === 0 && w.webview.length === 0 && w.confirm === 0 && w.pwn === 0, JSON.stringify(w)); };
    const OSC = (uri, text) => `\x1b]8;;${uri}\x1b\\${text}\x1b]8;;\x1b\\`;
    try {
        await Page.addScriptToEvaluateOnNewDocument({ source: WEBVIEW });
        for (const [w, h] of [[1280, 820], [390, 844]]) {
            const tag = `${w}px`;
            await Emulation.setDeviceMetricsOverride({ width: w, height: h, deviceScaleFactor: 1, mobile: w === 390 }); await Emulation.setTouchEmulationEnabled({ enabled: w === 390 });
            await Emulation.setEmulatedMedia({ features: w === 390 ? [{ name: 'hover', value: 'none' }, { name: 'pointer', value: 'coarse' }] : [] }); // a phone has no hover
            await Page.navigate({ url: BASE + '/' });
            await coralReady();
            const r = await httpJson('POST', '/api/sessions/launch', { working_dir: require('node:os').tmpdir(), agent_type: 'terminal', display_name: 'qa-extlink' + w });
            if (!r.data || !r.data.session_id) throw new Error(`launch: ${r.status} ${JSON.stringify(r.data)}`);
            const s = r.data; launched.push(s);
            await until(`(window._coralGetLiveSessions ? window._coralGetLiveSessions() : []).some(x => x.session_id === ${JSON.stringify(s.session_id)})`, 'the agent listed');
            await ev(`window.selectLiveSession(${JSON.stringify(s.session_name)}, 'terminal', ${JSON.stringify(s.session_id)}, ''); true`);
            await until(`(async () => { const t = ${XT}.getTerminal(); return !!t && !!t.textarea; })()`, 'the terminal');
            await ev(`(async () => { ${XT}.getTerminal().focus(); return true; })()`);
            { const b = await cell(2, 20); await Input.dispatchMouseEvent({ type: 'mousePressed', x: b.x, y: b.y, button: 'left', buttons: 1, clickCount: 1 }); await Input.dispatchMouseEvent({ type: 'mouseReleased', x: b.x, y: b.y, button: 'left', buttons: 0, clickCount: 1 }); await nextFrame(); } // the first click takes interactive control (a resize and redraw)
            const cols = await ev(`(async () => ${XT}.getTerminal().cols)()`);
            const expectOpened = async (what, url) => { const ok = await until(`window.__ext.length > 0`, `${what} handed to the system browser`); const x = JSON.parse(await went()); check(`${tag}: ${what} opens in the system browser`, ok && x.ext.length === 1 && x.ext[0] === url && x.webview.length === 0 && x.confirm === 0, JSON.stringify(x) + (ok ? '' : ' pointer=' + await ev(`document.querySelectorAll('.xterm-cursor-pointer').length`) + ' tip=' + await ev(`(() => { const t = document.querySelector('.terminal-link-tip'); return t ? !t.hidden : 'none'; })()`))); await ev(`window.__ext.length = 0; true`); };
            const cellOf = async (needle, shift = 0, rowShift = 0) => { const at = await where(needle); if (!at) throw new Error('not on screen: ' + needle); return cell(at.col + shift, at.row + rowShift); };
            // 1. plain
            await output('\r\nPlain: https://example.org/plain-link\r\n');
            let p = await cellOf('https://example.org/plain', 12); await click(p.x, p.y, true, `${tag}-plain`);
            await expectOpened('a plain https address', 'https://example.org/plain-link');
            // 2. wrapped across rows
            await output(`\r\n${'x'.repeat(cols - 12)}https://example.org/${'w'.repeat(40)}\r\n`);
            p = await cell(5, (await where('xhttps://')).row + 1); await click(p.x, p.y, true);
            await expectOpened('a wrapped https address (click on its second row)', `https://example.org/${'w'.repeat(40)}`);
            // 3. OSC 8 hyperlink
            await output(`\r\nOSC: ${OSC('https://example.org/osc', 'Open the report')}\r\n`);
            const tipText = () => ev(`(() => { const t = document.querySelector('.terminal-link-tip'); return t && !t.hidden ? t.textContent : null; })()`);
            check(`${tag}: the page has ${w === 390 ? 'no hover (emulated)' : 'hover'}`, (await ev(`matchMedia('(hover: none)').matches`)) === (w === 390));
            p = await cellOf('Open the report', 4);
            await click(p.x, p.y, true, `${tag}-osc8`, async () => { // the pointer is over the link, nothing pressed yet
                check(`${tag}: the real address shows for an OSC 8 link`, (await until(`!!document.querySelector('.terminal-link-tip') && !document.querySelector('.terminal-link-tip').hidden`, 'the address tip', 3000)) && (await tipText()) === 'https://example.org/osc', JSON.stringify(await tipText()));
                check(`${tag}: the tip is on screen`, await ev(`(() => { const r = document.querySelector('.terminal-link-tip').getBoundingClientRect(); return r.left >= 0 && r.top >= 0 && r.right <= innerWidth && r.bottom <= innerHeight; })()`));
                await shoot(`${tag}-osc8-tip`);
            });
            if (w === 390) { // no hover: that tap only showed the address; the second tap on the same link opens it
                await nothing(`${tag}: the first tap on an OSC 8 link`);
                await Input.dispatchMouseEvent({ type: 'mouseMoved', x: p.x, y: p.y }); await Input.dispatchMouseEvent({ type: 'mousePressed', x: p.x, y: p.y, button: 'left', buttons: 1, clickCount: 1 }); await Input.dispatchMouseEvent({ type: 'mouseReleased', x: p.x, y: p.y, button: 'left', buttons: 0, clickCount: 1 });
            }
            await expectOpened('an OSC 8 hyperlink', 'https://example.org/osc');
            if (w !== 390) { const off = await cell(2, 20); await Input.dispatchMouseEvent({ type: 'mouseMoved', x: off.x, y: off.y }); check(`${tag}: the tip goes when the pointer leaves`, await until(`!!document.querySelector('.terminal-link-tip') && document.querySelector('.terminal-link-tip').hidden`, 'the tip gone', 3000)); } // on a phone the tip ends with the second tap or after 6 s
            // 4. OSC 8 hyperlink whose text wraps
            await output(`\r\n${OSC('https://example.org/osc-wrapped', 'L'.repeat(cols + 10))}\r\n`);
            p = await cellOf('LLLLLLLL', 0, 1); await click(p.x, p.y, true);
            if (w === 390) { await Input.dispatchMouseEvent({ type: 'mouseMoved', x: p.x, y: p.y }); await Input.dispatchMouseEvent({ type: 'mousePressed', x: p.x, y: p.y, button: 'left', buttons: 1, clickCount: 1 }); await Input.dispatchMouseEvent({ type: 'mouseReleased', x: p.x, y: p.y, button: 'left', buttons: 0, clickCount: 1 }); }
            await expectOpened('an OSC 8 hyperlink that wraps (click on its second row)', 'https://example.org/osc-wrapped');
            // 5. dangerous schemes are no link
            for (const [name, uri] of [['javascript:', 'javascript:window.__pwn=1'], ['file:', 'file:///etc/passwd'], ['data:', 'data:text/html,<script>window.__pwn=1</script>']]) {
                await output(`\r\n${name} ${OSC(uri, 'Click ' + name.replace(':', ''))}\r\n`);
                p = await cellOf('Click ' + name.replace(':', ''), 3); await click(p.x, p.y, false);
                await nothing(`${tag}: an OSC 8 link to ${name}`);
            }
        }
    } finally {
        for (const s of launched) await httpJson('POST', `/api/sessions/live/${encodeURIComponent(s.session_name)}/kill`, { agent_type: 'terminal', session_id: s.session_id }).catch(() => {});
        await client.close();
    }
    const failed = results.filter(r => r === 'FAIL').length;
    console.log(`\n${results.length - failed}/${results.length} passed`);
    process.exit(failed ? 1 : 0);
}

run().catch(e => { console.error(e); process.exit(1); });
