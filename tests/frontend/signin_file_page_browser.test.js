// The first launch on Windows (task #24664): the tray opens the dashboard through a local page that meta-refreshes to the sign-in link (executil.TryOpenLogin, so the token is never in
// a command line). That chain starts on a file:// page, so the browser counts it as cross-site and does not send a SameSite=Strict cookie on it: when the link answered with a 302 to /, the
// browser came to / without the session it had just been given, strict local auth sent it to /auth, and a person who had just signed in saw "Create a password" (11 Windows installs did so
// and never came back). The link now answers with a small same-origin page whose refresh goes to the target, so that next navigation starts on Coral's own page and the cookie goes with it.
// On a server of its own (fresh data folder, strict local auth, telemetry off), asserted: 1. the tray's file page lands on the dashboard, signed in, not on /auth; 2. the link's answer is that
// page: 200, no token in it, its refresh a same-origin path, no-store, no-referrer, never framed, the cookie Strict and host-only, and the link works once; a path that would leave the origin
// becomes /; 3. a browser that is already signed in keeps working (an upgrade), and a second link signs it in again. Expects CDP_PORT and CORAL_TEST_BIN (run_cdp_suites.mjs). Fails first on main
// 84b5a1055b (1: /auth?locked=1, "Create a password"; 2: a 302).
const assert = require('node:assert/strict');
const fs = require('node:fs');
const net = require('node:net');
const path = require('node:path');
const { spawn, spawnSync } = require('./helpers/child_process.js');
const CDP = require('chrome-remote-interface');

const BIN = process.env.CORAL_TEST_BIN;
if (!BIN || !fs.existsSync(BIN)) { console.error('CORAL_TEST_BIN is not set to a built coral (run this through run_cdp_suites.mjs)'); process.exit(2); }
const sleep = ms => new Promise(r => setTimeout(r, ms)); // sleep-ok: server start-up poll spacing
const freePort = () => new Promise((res, rej) => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => res(p)); }); s.on('error', rej); });
const win = process.platform === 'win32';

async function freshServer() {
    const root = fs.mkdtempSync(path.join(require('./helpers/tmp_root'), 'coral-filepage-'));
    const data = path.join(root, 'data'); fs.mkdirSync(data);
    const port = await freePort(); assert.notEqual(port, 8420); assert.notEqual(port, 8450);
    const log = path.join(root, 'coral.log');
    const env = { ...process.env, CORAL_DATA_DIR: data, CORAL_TELEMETRY_DISABLED: '1', CORAL_NO_DEMO_SEED: '1' }; delete env.CORAL_CLOUD_URL;
    const proc = spawn(BIN, ['--home', data, '--host', '127.0.0.1', '--port', String(port), '--no-browser', '--cloud-url', 'off', '--strict-local-auth'],
        { env, stdio: ['ignore', fs.openSync(log, 'w'), fs.openSync(log, 'a')], detached: !win });
    let exited = null; proc.on('exit', (c, s) => { exited = `exit ${c} ${s}`; }); proc.on('error', e => { exited = String(e); });
    const base = `http://localhost:${port}`; // the tray's own address (cmd/coral-tray: http://localhost:<port>)
    for (let i = 0; i < 300; i++) {
        if (exited) throw new Error(`the fresh server did not start: ${exited}\n${fs.readFileSync(log, 'utf8').slice(-600)}`);
        try { if ((await fetch(`http://127.0.0.1:${port}/api/health`)).ok) break; } catch { /* not up yet */ }
        await sleep(100);
    }
    // a fresh single-use link, as the tray asks for one (coral open --print, signed with the command-line token)
    const link = (page = '') => { const r = spawnSync(BIN, ['open', '--print', '--url', base, '--home', data], { env, encoding: 'utf8', timeout: 30000, windowsHide: true });
        const m = /http\S+login_token=[\w-]+/.exec(r.stdout || ''); if (!m) throw new Error('no sign-in link: ' + (r.stdout || '') + (r.stderr || ''));
        if (!page) return m[0]; const u = new URL(m[0]); return `${u.origin}${page}${page.includes('?') ? '&' : '?'}login_token=${u.searchParams.get('login_token')}`; };
    // the tray's page (coral-go/internal/executil/browser.go writeLoginPage), written beside the data folder and opened as a file
    const esc = s => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&#34;').replace(/'/g, '&#39;');
    const filePage = l => { const f = path.join(root, `coral-signin-${Date.now()}.html`), e = esc(l);
        fs.writeFileSync(f, `<!DOCTYPE html><html><head><meta charset="utf-8"><meta name="referrer" content="no-referrer"><meta http-equiv="refresh" content="0;url=${e}"><title>Opening Coral</title></head><body><p>Opening Coral. If nothing happens, <a href="${e}" rel="noreferrer">open the dashboard</a>.</p></body></html>`);
        return 'file:///' + f.replace(/\\/g, '/').replace(/^\//, ''); };
    const stop = async () => {
        try { if (win) proc.kill(); else process.kill(-proc.pid, 'SIGTERM'); } catch { /* gone */ }
        for (let i = 0; i < 50 && !exited; i++) await sleep(100);
        try { if (!win) process.kill(-proc.pid, 'SIGKILL'); } catch { /* gone */ }
        fs.rmSync(root, { recursive: true, force: true });
    };
    return { base, link, filePage, stop };
}

(async () => {
    const client = await CDP({ port: Number(process.env.CDP_PORT || 9222) });
    const { Page, Runtime } = client; await Page.enable();
    const ev = async x => { const r = await Runtime.evaluate({ expression: x, returnByValue: true, awaitPromise: true }); if (r.exceptionDetails) throw new Error(JSON.stringify(r.exceptionDetails).slice(0, 300)); return r.result.value; };
    const failures = [];
    const scenario = async (name, fn) => { let s; try { s = await freshServer(); await fn(s); console.log('PASS ' + name); } catch (e) { failures.push(name); console.log('FAIL ' + name + ': ' + (e && e.message)); } finally { if (s) await s.stop().catch(() => {}); } };
    // where the page settled: its address and whether it is the dashboard (the app's shell and a signed-in read) or the sign-in page
    const settle = async (base, label) => {
        let seen = '';
        for (let i = 0; i < 100; i++) { seen = await ev('location.href').catch(() => ''); if (seen.startsWith(base) && !/login_token=/.test(seen)) break; await sleep(100); }
        // the dashboard's first reads done (the app's readiness hook, settings in), or the 401 that sends it to /auth
        for (let i = 0; i < 150; i++) {
            const at = await ev(`location.pathname.startsWith('/auth') ? 'auth' : (window.__coralReady ? 'shell' : '')`).catch(() => '');
            if (at === 'auth') break;
            if (at === 'shell' && await ev(`Promise.race([Promise.resolve(window.__coralReady).then(() => true), new Promise(r => setTimeout(() => r(false), 15000))])`).catch(() => false)) break;
            await sleep(100);
        }
        return ev(`(async () => ({ href: location.href.replace(/login_token=[^&]+/, 'login_token=…'), path: location.pathname, create: !!document.getElementById('create-form'), title: document.title,
            settings: await fetch('/api/settings', { cache: 'no-store', credentials: 'same-origin' }).then(r => r.status).catch(e => String(e)) }))()`).then(r => ({ ...r, label }));
    };
    const onDashboard = (r, why) => assert.ok(!r.path.startsWith('/auth') && !r.create && r.settings === 200, `${why}: ${JSON.stringify(r)}`);
    try {
        await scenario('1. the tray\'s file page signs in and lands on the dashboard, not on "Create a password"', async s => {
            await Page.navigate({ url: s.filePage(s.link()) });
            onDashboard(await settle(s.base, 'file page'), 'opened the way the tray opens it');
        });
        await scenario('2. the link answers with a same-origin page: no token in it, no-store, not framed, the cookie Strict and host-only, single use', async s => {
            const l = s.link('/inbox/needs?x=1'), token = new URL(l).searchParams.get('login_token');
            const r = await fetch(l, { redirect: 'manual' }), body = await r.text(), h = k => r.headers.get(k) || '';
            assert.equal(r.status, 200, `the link answers 200 with a page, not ${r.status} ${h('location')}`);
            assert.ok(!body.includes(token) && !h('location').includes(token), 'the page and its headers do not carry the token');
            const to = (/http-equiv="refresh" content="0;\s*url=([^"]+)"/i.exec(body) || [])[1];
            assert.equal(to && to.replace(/&amp;/g, '&'), '/inbox/needs?x=1', 'the refresh goes to the same page, a same-origin path: ' + body.slice(0, 400));
            assert.match(h('cache-control'), /no-store/); assert.equal(h('referrer-policy'), 'no-referrer'); assert.equal(h('x-frame-options'), 'DENY');
            assert.match(h('content-security-policy'), /frame-ancestors 'none'/);
            const cookie = r.headers.getSetCookie().find(c => /^coral_session_/.test(c)) || '';
            assert.match(cookie, /SameSite=Strict/i, 'the session cookie stays Strict: ' + cookie.replace(/=[^;]+/, '=…'));
            assert.ok(/HttpOnly/i.test(cookie) && /Path=\//.test(cookie) && !/Domain=/i.test(cookie), 'HttpOnly, Path=/, host-only: ' + cookie.replace(/=[^;]+/, '=…'));
            const again = await fetch(l, { redirect: 'manual' });
            assert.ok(again.status !== 200 || /did not work/.test(await again.text()), 'the link works once');
            const odd = s.link('//example.com/x'), r3 = await fetch(odd, { redirect: 'manual' }), b3 = await r3.text();
            const to3 = (/http-equiv="refresh" content="0;\s*url=([^"]+)"/i.exec(b3) || [])[1] || '';
            assert.ok(to3.startsWith('/') && !to3.startsWith('//') && !to3.includes('\\'), 'a path that would leave the origin stays on it: ' + to3);
        });
        await scenario('3. a browser already signed in keeps working, and a second link signs it in again (an upgrade)', async s => {
            await Page.navigate({ url: s.link() }); // signed in the way it was before this change: the link typed or opened directly
            onDashboard(await settle(s.base, 'link'), 'signed in by the link itself');
            await Page.navigate({ url: s.base + '/' }); onDashboard(await settle(s.base, 'reload'), 'the same browser opens Coral again');
            await Page.navigate({ url: s.filePage(s.link()) }); onDashboard(await settle(s.base, 'second link'), 'a second sign-in from the tray');
        });
    } finally { await client.close(); }
    if (failures.length) { console.log(`FAIL ${failures.length} of 3`); process.exit(1); }
    console.log('PASS signin_file_page');
})().catch(e => { console.error('FAIL', e); process.exit(1); });
