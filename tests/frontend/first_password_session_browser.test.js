// #27948: a real empty install, first password through the dashboard, reload and another page in the same browser context. No auth responses are mocked.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const net = require('node:net');
const CDP = require('./helpers/cdp');
const { spawn } = require('./helpers/child_process');
const pause = ms => new Promise(r => setTimeout(r, ms)); // sleep-ok: isolated server readiness
const freePort = () => new Promise(resolve => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)); }); });
(async () => {
    const root = fs.mkdtempSync(path.join(require('./helpers/tmp_root'), 'coral-first-password-'));
    const data = path.join(root, 'data'), home = path.join(root, 'home');
    fs.mkdirSync(data); fs.mkdirSync(home);
    const port = await freePort(), base = `http://127.0.0.1:${port}`;
    const log = fs.openSync(path.join(root, 'server.log'), 'w');
    const server = spawn(process.env.CORAL_TEST_BIN, ['--home', data, '--host', '127.0.0.1', '--port', String(port), '--no-browser', '--cloud-url', 'off', '--backend', 'pty'], { env: { ...process.env, HOME: home, CORAL_DATA_DIR: data, CORAL_TELEMETRY_DISABLED: '1', CORAL_NO_DEMO_SEED: '1' }, stdio: ['ignore', log, log] });
    let browser, context;
    const clients = [];
    try {
        let ready = false;
        for (let i = 0; i < 200; i++) { try { ready = (await fetch(base + '/api/health')).ok; } catch {} if (ready) break; await pause(100); }
        assert.ok(ready, 'isolated server starts');
        const cdpPort = Number(process.env.CDP_PORT || 9222);
        const info = await (await fetch(`http://127.0.0.1:${cdpPort}/json/version`)).json();
        browser = await CDP({ target: info.webSocketDebuggerUrl });
        context = (await browser.Target.createBrowserContext()).browserContextId;
        const page = async () => {
            const { targetId } = await browser.Target.createTarget({ url: 'about:blank', browserContextId: context });
            const c = await CDP({ port: cdpPort, target: targetId }); clients.push(c);
            await Promise.all([c.Page.enable(), c.Runtime.enable()]);
            const ev = async expression => { const r = await c.Runtime.evaluate({ expression, awaitPromise: true, returnByValue: true }); if (r.exceptionDetails) throw new Error(JSON.stringify(r.exceptionDetails)); return r.result.value; };
            return { c, ev, wait: require('./helpers/wait').bind(ev).waitFor };
        };
        const first = await page();
        await first.c.Emulation.setDeviceMetricsOverride({ width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
        const key = fs.readFileSync(path.join(data, 'api_key'), 'utf8').trim();
        await first.c.Page.navigate({ url: base + '/?api_key=' + encodeURIComponent(key) });
        await first.wait(`document.readyState === 'complete'`, 'dashboard loaded');
        // Answer the optional Hub offer, then let normal startup open its password step.
        await first.wait(`!!document.getElementById('set-password-modal') || !!document.querySelector('#editions-modal [data-editions=skip]')`, 'first-run offer');
        await first.ev(`document.querySelector('#editions-modal [data-editions=skip]')?.click(); true`);
        await first.wait(`!!document.getElementById('set-password-new')`, 'first password dialog');
        await first.ev(`document.getElementById('set-password-new').value = 'first-password-test-27948'; document.getElementById('set-password-confirm').value = 'first-password-test-27948'; document.getElementById('set-password-form').requestSubmit(); true`);
        await first.wait(`!document.getElementById('set-password-modal') || !!document.getElementById('set-password-error')?.textContent`, 'password submission settles');
        assert.equal(await first.ev(`document.getElementById('set-password-error')?.textContent || ''`), '', 'password accepted');
        const status = await first.ev(`fetch('/api/system/auth-status').then(r => r.json())`);
        assert.equal(status.password_set, true, 'the first password is saved');
        assert.equal(status.authenticated, true, 'setting browser stays signed in');
        await first.c.Page.navigate({ url: base + '/' });
        await first.wait(`document.readyState === 'complete'`, 'reload completed');
        assert.notEqual(await first.ev(`location.pathname`), '/auth', 'reload opens dashboard without another password');
        const second = await page();
        await second.c.Page.navigate({ url: base + '/' });
        await second.wait(`document.readyState === 'complete'`, 'second page loaded');
        assert.notEqual(await second.ev(`location.pathname`), '/auth', 'same-context fresh page remains signed in');
        assert.equal(await second.ev(`fetch('/api/system/auth-status').then(r => r.json()).then(s => s.authenticated && s.password_set)`), true);
        console.log('PASS first password saved once; reload and fresh same-browser page stay signed in');
    } finally {
        for (const c of clients) await c.close();
        if (browser) { if (context) await browser.Target.disposeBrowserContext({ browserContextId: context }); await browser.close(); }
        if (server.exitCode === null) {
            await new Promise(resolve => {
                const deadline = setTimeout(() => server.kill('SIGKILL'), 5000); // bounded shutdown, cleared on exit
                server.once('exit', () => { clearTimeout(deadline); resolve(); });
                server.kill('SIGTERM');
            });
        }
        fs.closeSync(log); fs.rmSync(root, { recursive: true, force: true });
    }
})().catch(e => { console.error(e); process.exit(1); });
