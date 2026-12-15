// Task #26602: coral://artifacts/<64 hex> printed in an agent's terminal is a link: a click opens it in the artifact viewer, also when the words wrap onto the next row; a lookalike (63 or 65 hex, other host)
// is no link. Real isolated server, a real terminal agent (a shell); output is written into the viewer's xterm and a real mouse moves over and clicks the cell.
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

// window.__sent: every frame the page sends on the terminal socket (parsed).
const WRAP = `(function(){ const Real = window.WebSocket; window.__sent = [];
  function W(u, p) { const s = p === undefined ? new Real(u) : new Real(u, p);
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
    const ev = async (x) => { const r = await Runtime.evaluate({ expression: x, awaitPromise: true, returnByValue: true }); if (r.exceptionDetails) throw new Error('page eval: ' + JSON.stringify(r.exceptionDetails).slice(0, 300)); return r.result.value; };
    const { waitFor, waitStable, nextFrame, coralReady } = require('./helpers/wait').bind(ev);
    const until = (expression, what, timeout = 8000) => waitFor(expression, what, { soft: true, timeout });
    const XT = `(await import((window.__coralStatic||'/static/')+'xterm_renderer.js'))`;
    let HEX = '9222' + 'ab12'.repeat(15); // replaced by the digest of a real file once the agent has one
    const output = s => ev(`(async () => { const t = ${XT}.getTerminal(); await new Promise(r => t.write(${JSON.stringify(s)}, r)); return true; })()`);
    const viewerOpen = () => ev(`(() => { const d = document.getElementById('artifact-viewer'); return !!d && !d.hidden && getComputedStyle(d).display !== 'none'; })()`);
    const closeViewer = () => ev(`(() => { const d = document.getElementById('artifact-viewer'); if (d) { try { d.close(); } catch {} d.hidden = true; d.style.display = 'none'; } return true; })()`);
    // the page's coordinates of terminal cell (col, row), both 1-based, and the viewport row of the last written line
    const cell = (c, r) => ev(`(async () => { const t = ${XT}.getTerminal(), box = document.querySelector('.xterm-screen').getBoundingClientRect();
        return { x: box.left + (${c} - 0.5) * box.width / t.cols, y: box.top + (${r} - 0.5) * box.height / t.rows }; })()`);
    const where = needle => ev(`(async () => { const t = ${XT}.getTerminal(), b = t.buffer.active; for (let y = 0; y < t.rows; y++) { const l = b.getLine(b.viewportY + y); if (!l) continue; const i = l.translateToString(false).indexOf(${JSON.stringify(needle)}); if (i >= 0) return { col: i + 1, row: y + 1 }; } return null; })()`);
    const shoot = async n => { const d = process.env.CORAL_SCREENSHOT_DIR; if (d) { require('node:fs').mkdirSync(d, { recursive: true }); require('node:fs').writeFileSync(`${d}/${n}.png`, Buffer.from((await Page.captureScreenshot({ format: 'png' })).data, 'base64')); } };
    // move over the cell, wait for xterm to have found a link under the mouse (its pointer cursor class; a lookalike never gets one, so that wait is short), then press and release
    const click = async (x, y, expectLink = true, shot = '') => {
        await Input.dispatchMouseEvent({ type: 'mouseMoved', x: 3, y: 3 }); // off the terminal first: a pointer class left by an earlier hover must not stand for this one
        await until(`document.querySelectorAll('.xterm-cursor-pointer').length === 0`, 'the earlier hover is gone', 3000);
        await Input.dispatchMouseEvent({ type: 'mouseMoved', x, y }); await Input.dispatchMouseEvent({ type: 'mouseMoved', x: x + 1, y });
        if (expectLink) await until(`document.querySelectorAll('.xterm-cursor-pointer').length > 0`, 'xterm found a link under the mouse', 3000);
        else await waitStable(`document.querySelectorAll('.xterm-cursor-pointer').length`, 'the hover to stay quiet (no link may appear)', 300);
        if (shot) await shoot(shot + '-hover');
        await Input.dispatchMouseEvent({ type: 'mousePressed', x, y, button: 'left', buttons: 1, clickCount: 1 }); await Input.dispatchMouseEvent({ type: 'mouseReleased', x, y, button: 'left', buttons: 0, clickCount: 1 });
    };
    const diag = row => ev(`(() => { const d = document.getElementById('artifact-viewer'); return { row: ${row}, viewer: !d ? 'none' : { hidden: d.hidden, display: getComputedStyle(d).display }, pointerRows: document.querySelectorAll('.xterm-cursor-pointer').length, asked: window.__art }; })()`);
    try {
        await Page.navigate({ url: BASE + '/' });
        await coralReady();
        const r = await httpJson('POST', '/api/sessions/launch', { working_dir: require('node:os').tmpdir(), agent_type: 'terminal', display_name: 'qa-artlink' });
        if (!r.data || !r.data.session_id) throw new Error(`launch: ${r.status} ${JSON.stringify(r.data)}`);
        const s = r.data; launched.push(s);
        // a real file the agent stored, so the link names something the viewer can show
        const up = await ev(`fetch('/api/agent/artifacts?session_id=' + ${JSON.stringify(s.session_id)}, { method: 'POST', headers: { 'X-Artifact-Name': 'plan.md', 'X-Artifact-Media-Type': 'text/markdown' }, body: '# Launch plan\\n\\nThe report the agent printed a link to.\\n' }).then(async x => ({ status: x.status, body: await x.json().catch(() => ({})) }))`);
        const got = String((up.body && (up.body.digest || up.body.id || up.body.hex)) || '').replace(/^sha256:/, '').replace(/^coral:\/\/artifacts\//, '');
        if (up.status >= 300 || got.length !== 64) throw new Error('upload: ' + JSON.stringify(up).slice(0, 200));
        HEX = got;
        await until(`(window._coralGetLiveSessions ? window._coralGetLiveSessions() : []).some(x => x.session_id === ${JSON.stringify(s.session_id)})`, 'the agent listed');
        await ev(`window.selectLiveSession(${JSON.stringify(s.session_name)}, 'terminal', ${JSON.stringify(s.session_id)}, ''); true`);
        await until(`(async () => { const t = ${XT}.getTerminal(); return !!t && !!t.textarea; })()`, 'the terminal');
        await ev(`(async () => { const t = ${XT}.getTerminal(), ps = t._core._linkProviderService.linkProviders, mine = ps[ps.length - 1], orig = mine.provideLinks.bind(mine); window.__calls = []; mine.provideLinks = (y, cb) => orig(y, l => { window.__calls.push([y, l ? l.length : 0]); cb(l); }); return true; })()`);
        await ev(`(() => { const R = window.fetch; window.__art = []; window.fetch = function (u, o) { const url = String(u && u.url || u); if (url.includes('${HEX}')) window.__art.push(url); return R.apply(this, arguments); }; return true; })()`);
        await ev(`(async () => { ${XT}.getTerminal().focus(); return true; })()`); // a person is in the terminal when they click a link: a click on an unfocused one first takes focus and xterm redraws, which drops the hover
        // the first click in a terminal takes interactive control of it, which resizes it and redraws every row (that drops a hover); a person has done that long before they click a link
        { const b = await cell(2, 20); await Input.dispatchMouseEvent({ type: 'mousePressed', x: b.x, y: b.y, button: 'left', buttons: 1, clickCount: 1 }); await Input.dispatchMouseEvent({ type: 'mouseReleased', x: b.x, y: b.y, button: 'left', buttons: 0, clickCount: 1 });
          await nextFrame(); }
        // baseline: does xterm's own web link hover answer a real mouse here (the pointer class)?
        await output('\r\nsee https://example.com/abc here\r\n');
        const base = await where('https://example.com');
        const bp = await cell(base.col + 8, base.row);
        await Input.dispatchMouseEvent({ type: 'mouseMoved', x: bp.x, y: bp.y }); await Input.dispatchMouseEvent({ type: 'mouseMoved', x: bp.x + 1, y: bp.y });
        check('baseline: xterm finds a web link under a real mouse', await until(`document.querySelectorAll('.xterm-cursor-pointer').length > 0`, 'web link hover', 3000), JSON.stringify(await diag(base.row)));
        await closeViewer(); await ev(`window.__art.length = 0; true`);
        // a link on one row
        await output(`\r\nReport: coral://artifacts/${HEX}\r\n`);
        const at = await where('Report: coral://artifacts/');
        check('the printed link is on screen', !!at, JSON.stringify(at));
        const p = await cell(at.col + 'Report: coral://artifacts/'.length + 5, at.row);
        await click(p.x, p.y, true, 'link');
        const ok1 = await until(`window.__art.length > 0`, 'the artifact was asked for');
        await until(`!!document.getElementById('artifact-viewer') && getComputedStyle(document.getElementById('artifact-viewer')).display !== 'none'`, 'the viewer on screen', 3000); await shoot('link-opened');
        check('a click on the link opens the artifact (its file is asked for)', ok1, JSON.stringify(await diag(at.row)));
        await closeViewer(); await ev(`window.__art.length = 0; true`);
        // a link that wraps onto the next row: the click on its second row opens it too
        const cols = await ev(`(async () => ${XT}.getTerminal().cols)()`);
        await output(`\r\n${'x'.repeat(cols - 20)}coral://artifacts/${HEX}\r\n`);
        const w = await where('xcoral://artifacts/'); // the earlier plain link has the same words: find this one by the filler in front
        const rows = await ev(`(async () => { const t = ${XT}.getTerminal(), b = t.buffer.active; let n = 0; for (let y = 0; y < t.rows; y++) { const l = b.getLine(b.viewportY + y); if (l && l.isWrapped) n++; } return n; })()`);
        check('the long link is wrapped across rows', rows >= 1, `${rows} wrapped rows`);
        const q = await cell(5, w.row + 1);
        await click(q.x, q.y);
        const ok2 = await until(`window.__art.length > 0`, 'the artifact was asked for, wrapped');
        check('a click on the wrapped part opens the viewer', ok2, JSON.stringify(await diag(w.row + 1)));
        await closeViewer();
        // the viewer I just opened still fetches (readers, reveal, ...): let that settle before counting what the lookalike clicks ask for
        await waitStable(`window.__art.length`, 'the viewer to finish its requests', 500); await ev(`window.__art.length = 0; true`);
        // lookalikes are no link
        await output(`\r\nLook: coral://artifacts/${HEX.slice(1)} and coral://artifact/${HEX} and coral://artifacts/${HEX}0\r\n`);
        const lk = await where('Look: ');
        for (const [name, off] of [['63 hex', 'Look: coral://artifacts/'.length + 5], ['another host', 'Look: coral://artifacts/'.length + 63 + ' and coral://artifact/'.length + 5]]) {
            const c = await cell(lk.col + off, lk.row);
            await click(c.x, c.y, false);
            await waitStable(`window.__art.length + ':' + document.querySelectorAll('.xterm-cursor-pointer').length`, 'the page to stay quiet after the click', 400);
            check(`a lookalike (${name}) opens nothing`, !(await viewerOpen()) && (await ev(`window.__art.length`)) === 0);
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
