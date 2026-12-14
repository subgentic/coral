// Task #23924: the Info tab on a real (mock-agent) session of a fresh isolated install: no fixtures, the page's own live feed and info route.
// The summary fills from the live row, the four sections stand in order, Technical is closed, and nothing in the tab reads "undefined" or stays empty.
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const CDP = require('./helpers/cdp');
const { BASE } = require('./test_base');
const { readyMock } = require('./helpers/ready_mock_agent');
if (process.platform === 'win32') { console.log('SKIPPED: ready mock wrapper requires POSIX'); process.exit(0); }
(async () => {
    const client = await CDP({ port: Number(process.env.CDP_PORT || 9222) });
    const { Page, Runtime, Emulation } = client;
    const ev = async expression => { const r = await Runtime.evaluate({ expression, awaitPromise: true, returnByValue: true }); if (r.exceptionDetails) throw new Error(JSON.stringify(r.exceptionDetails)); return r.result.value; };
    const { waitFor, coralReady } = require('./helpers/wait').bind(ev);
    const api = (method, p, body) => ev(`fetch(${JSON.stringify(p)}, {method:${JSON.stringify(method)}, headers:{'Content-Type':'application/json'}, body:${body === undefined ? 'undefined' : JSON.stringify(JSON.stringify(body))}}).then(async r => ({status:r.status, data: await r.json().catch(() => null)}))`);
    const shot = async name => { const dir = process.env.CORAL_SCREENSHOT_DIR; if (!dir) return; fs.mkdirSync(dir, { recursive: true }); await ev(`document.querySelectorAll('.toast').forEach(t => t.remove()); true`); fs.writeFileSync(`${dir}/${name}.png`, Buffer.from((await Page.captureScreenshot({ format: 'png' })).data, 'base64')); };
    let mock;
    try {
        await Page.enable(); await Runtime.enable();
        await Emulation.setDeviceMetricsOverride({ width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
        await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await coralReady();
        mock = await readyMock(api);
        const a = await mock.launch('Real info mock');
        const id = JSON.stringify(a.session_id);
        const row = `(window._coralGetLiveSessions() || []).find(s => s.session_id === ${id})`;
        await waitFor(`!!(${row}) && !(${row}).starting`, 'the launched agent is in the live feed', { timeout: 40000 });
        await ev(`window.selectLiveSession(${JSON.stringify(a.session_name)}, 'claude', ${id}, 'local'); window.toggleAgenticPanel && window.toggleAgenticPanel(true); window.switchAgenticTab('info', 'top'); true`);
        await waitFor(`!document.getElementById('info-tab-grid').hidden && document.getElementById('info-agent-name').textContent !== ''`, 'the Info tab fills for the real agent', { timeout: 20000 });

        console.log('The summary: name, state, what it runs on, the folder; the four sections in order, Technical closed');
        const t = await ev(`(() => { const q = id => document.getElementById(id); return {
            name: q('info-agent-name').textContent, state: q('info-state').textContent, type: q('info-agent-type').textContent, folder: q('info-folder').textContent,
            secs: [...document.querySelectorAll('.info-sec[data-sec]')].map(s => s.dataset.sec) /* the lazy Background jobs section (no data-sec) may or may not be in yet */, techOpen: q('info-sec-tech-toggle').getAttribute('aria-expanded'),
            text: q('info-tab').innerText } })()`);
        assert.ok(t.name && t.state && t.folder, 'the summary has a name, a state and a folder: ' + JSON.stringify(t));
        assert.match(t.type, /^Claude Code/, 'Runs on says Claude Code: ' + t.type);
        assert.deepEqual(t.secs, ['reminders', 'instr', 'tools', 'tech'], 'four sections, in order');
        assert.equal(t.techOpen, 'false', 'Technical is closed on a fresh install');
        assert.doesNotMatch(t.text, /undefined|null|\[object/, 'no raw value in the tab');
        await shot('real-info-1280');

        console.log('Technical opened: the session, the log, the attach command, the whole folder');
        await ev(`document.getElementById('info-sec-tech-toggle').click(); true`);
        const tech = await ev(`(() => { const q = id => document.getElementById(id); return { cmd: q('info-tmux-command').textContent, sess: q('info-tmux-session').textContent, log: q('info-log-path').textContent, dir: q('info-working-dir').textContent, copy: !q('info-copy-btn').hidden } })()`);
        assert.ok(tech.dir.startsWith('/'), 'the whole folder path: ' + JSON.stringify(tech));
        assert.ok(tech.sess || tech.cmd, 'a session or an attach command: ' + JSON.stringify(tech));
        await shot('real-info-1280-technical');

        console.log('At 390 px: one column, no sideways scroll');
        await Emulation.setDeviceMetricsOverride({ width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
        await ev(`document.getElementById('info-sec-tech-toggle').getAttribute('aria-expanded') === 'true' && document.getElementById('info-sec-tech-toggle').click(); true`);
        await ev(`window.toggleAgenticPanel && window.toggleAgenticPanel(true); window.switchAgenticTab('info', 'top'); true`);
        await waitFor(`!document.getElementById('info-tab-grid').hidden && document.getElementById('info-tab').getClientRects().length > 0`, 'the Info tab is on screen at 390 px');
        const wide = await ev(`(() => { const p = document.getElementById('agentic-panel-info'); return { side: document.documentElement.scrollWidth > innerWidth + 1 || p.scrollWidth > p.clientWidth + 1 } })()`);
        assert.equal(wide.side, false, 'nothing runs sideways at 390 px');
        await shot('real-info-390');
        console.log('PASS info on a real mock agent');
    } finally { if (mock) await mock.stop(); await client.close(); }
})().catch(e => { console.error(e); process.exit(1); });
