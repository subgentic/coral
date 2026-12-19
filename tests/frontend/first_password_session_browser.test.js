// #27948/#27958: a real empty install, first password through the dashboard, reload and another page in the same browser context. No auth responses are mocked.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const net = require('node:net');
const CDP = require('./helpers/cdp');
const { spawn } = require('./helpers/child_process');
const pause = ms => new Promise(r => setTimeout(r, ms)); // sleep-ok: isolated server readiness
const freePort = () => new Promise(resolve => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)); }); });
async function scenario(entry) {
    const root = fs.mkdtempSync(path.join(require('./helpers/tmp_root'), 'coral-first-password-'));
    const data = path.join(root, 'data'), home = path.join(root, 'home');
    fs.mkdirSync(data); fs.mkdirSync(home);
    // A prod-tier binary uses the same throwaway Terms marker as the CDP runner.
    fs.mkdirSync(path.join(home, '.coral')); fs.writeFileSync(path.join(home, '.coral', '.eula-accepted'), 'accepted\n');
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
        const postSaveNavigations = [];
        let submitted = false;
        first.c.Page.frameNavigated(({ frame }) => { if (submitted && !frame.parentId) postSaveNavigations.push(new URL(frame.url).pathname); });
        if (entry === 'plain') {
            await first.c.Page.navigate({ url: base + '/' });
            await first.wait(`!!document.getElementById('create-form') && document.documentElement.dataset.authReady === 'true'`, 'plain address offers its first password step');
            assert.equal(await first.ev(`new URL(location.href).searchParams.has('api_key')`), false, 'plain entry never adds an API key');
            submitted = true;
            await first.ev(`document.getElementById('password').value = 'first-password-test-27948'; document.getElementById('confirm').value = 'first-password-test-27948'; document.getElementById('create-form').requestSubmit(); true`);
            await first.wait(`location.pathname !== '/auth' && document.readyState === 'complete'`, 'plain first-password form opens dashboard');
        } else {
            const key = fs.readFileSync(path.join(data, 'api_key'), 'utf8').trim();
            await first.c.Page.navigate({ url: base + '/?api_key=' + encodeURIComponent(key) });
            await first.wait(`document.readyState === 'complete'`, 'dashboard loaded');
            // Answer the optional Hub offer, then let normal startup open its password step.
            await first.wait(`!!document.getElementById('set-password-modal') || !!document.querySelector('#editions-modal [data-editions=skip]')`, 'first-run offer');
            await first.ev(`document.querySelector('#editions-modal [data-editions=skip]')?.click(); true`);
            await first.wait(`!!document.getElementById('set-password-new')`, 'first password dialog');
            submitted = true;
            await first.ev(`document.getElementById('set-password-new').value = 'first-password-test-27948'; document.getElementById('set-password-confirm').value = 'first-password-test-27948'; document.getElementById('set-password-form').requestSubmit(); true`);
            await first.wait(`!document.getElementById('set-password-modal') || !!document.getElementById('set-password-error')?.textContent`, 'password submission settles');
            assert.equal(await first.ev(`document.getElementById('set-password-error')?.textContent || ''`), '', 'password accepted');
        }
        const status = await first.ev(`fetch('/api/system/auth-status').then(r => r.json())`);
        assert.equal(status.password_set, true, 'the first password is saved');
        assert.equal(status.authenticated, true, 'setting browser stays signed in');
        assert.equal(await first.ev(`!!document.getElementById('create-form') || !!document.getElementById('set-password-modal')`), false, `${entry}: no second password page immediately after saving`);
        assert.equal(postSaveNavigations.includes('/auth'), false, `${entry}: saving never navigates to another password page`);
        await first.c.Page.navigate({ url: base + '/' });
        await first.wait(`document.readyState === 'complete'`, 'reload completed');
        assert.notEqual(await first.ev(`location.pathname`), '/auth', 'reload opens dashboard without another password');
        const second = await page();
        await second.c.Page.navigate({ url: base + '/' });
        await second.wait(`document.readyState === 'complete'`, 'second page loaded');
        assert.notEqual(await second.ev(`location.pathname`), '/auth', 'same-context fresh page remains signed in');
        assert.equal(await second.ev(`fetch('/api/system/auth-status').then(r => r.json()).then(s => s.authenticated && s.password_set)`), true);
        console.log(`PASS ${entry}: first password saved once, no second password page; reload and fresh same-browser page stay signed in`);
    } finally {
        for (const c of clients) await c.close();
        if (browser) { if (context) await browser.Target.disposeBrowserContext({ browserContextId: context }); await Object.getPrototypeOf(browser).close.call(browser); } // disconnect CDP; the browser endpoint also exposes Browser.close
        if (server.exitCode === null) {
            await new Promise(resolve => {
                const deadline = setTimeout(() => server.kill('SIGKILL'), 5000); // bounded shutdown, cleared on exit
                server.once('exit', () => { clearTimeout(deadline); resolve(); });
                server.kill('SIGTERM');
            });
        }
        fs.closeSync(log); fs.rmSync(root, { recursive: true, force: true });
    }
}
(async () => { for (const entry of ['key', 'plain']) await scenario(entry); })().catch(e => { console.error(e); process.exit(1); });
