// In the app window, a script's window.open opens in the system browser (task #26568, the Operator: "Open in Dropbox on native app is not opening the web browser"), at 1280 and 390.
// The page gets the app window's own init script (linkInterceptScript, read from coral-go/cmd/coral-app/links.go as it is) before its own, and a stand-in for the
// page-facing _coralOpenExternal that records what it is given; the webview's own window.open is replaced by one that records too (the real one drops the call).
// Pressed as a person would: "Open in Dropbox" in a file's Share menu, Connect Dropbox in the Share dialog, and the Hub's "Open in Coral Hub" there each hand their address to
// _coralOpenExternal, never to the webview. Every server answer is the page's own fetch (no Dropbox call, no live sign-in, no app window launched).
const fs = require('node:fs');
const path = require('node:path');
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;
const { H3, STUB } = require('./helpers/artifact_versions_stub');
const { coralReady } = require('./helpers/wait');
const { PROVIDERS_STUB } = require('./helpers/share_providers_stub');
const S = `(window.__coralStatic || '/static/')`;
const AUTH = 'https://www.dropbox.com/oauth2/authorize?client_id=test&state=s1';
const IN_DROPBOX = 'https://www.dropbox.com/home/Coral/release-plan.md';
const HUB = `https://hub.example.test/dropbox/share/srv_1/${H3}`;
const LINKS = fs.readFileSync(path.join(__dirname, '..', '..', 'coral-go', 'cmd', 'coral-app', 'links.go'), 'utf8');
const APP_SCRIPT = /const linkInterceptScript = `([\s\S]*?)`/.exec(LINKS)[1];
// What the webview has before the app's script: a window.open that records (the real one drops a script's call), then the app's script, then the dashboard.
const WEBVIEW = `window.__webview = []; window.__ext = []; window.open = function(u, t) { window.__webview.push(String(u) + ' ' + String(t)); return null; };\n${APP_SCRIPT}`;

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const results = [];
    const check = (label, cond, detail) => { results.push(!!cond); console.log(`[${cond ? 'PASS' : 'FAIL'}] ${label}${detail !== undefined ? ' - ' + detail : ''}`); };
    const press = re => ev(`(() => { const b = [...document.querySelectorAll('#dropbox-share-dialog .modal-footer button, #dropbox-share-dialog .modal-body button')].find(b => ${re}.test(b.textContent)); if (b) b.click(); return !!b; })()`);
    const went = () => ev(`JSON.stringify({ ext: window.__ext, webview: window.__webview })`);
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD }); await Page.addScriptToEvaluateOnNewDocument({ source: WEBVIEW });
        for (const [w, h, mobile] of [[1280, 820, false], [390, 844, true]]) {
            const tag = `${w}px`;
            await Emulation.setDeviceMetricsOverride({ width: w, height: h, deviceScaleFactor: 1, mobile }); await Emulation.setTouchEmulationEnabled({ enabled: mobile });
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install();
            await coralReady(ev); await ev(PROVIDERS_STUB); await ev(STUB);
            await ev(`(() => { const inner = window.fetch; window._coralOpenExternal = u => { window.__ext.push(String(u)); }; window.__hub = null;
                const json = (o, s) => Promise.resolve(new Response(JSON.stringify(o), { status: s || 200, headers: { 'Content-Type': 'application/json' } }));
                window.fetch = (u, o) => { const p = new URL(String(u), location.origin).pathname, m = (o && o.method) || 'GET';
                    if (p === '/api/dropbox/share/${H3}' && m === 'GET') return json(window.__hub ? { connected: false, hub: window.__hub } : { connected: false });
                    if (p === '/api/dropbox/connect' && m === 'POST') return json({ authorize_url: '${AUTH}' });
                    if (p === '/api/dropbox/status' && m === 'GET') return json({ connected: false, signin_pending: true });
                    return inner(u, o); };
                return true; })()`);
            check(`${tag}: the page has the app window's script (window.open is the shim)`, await ev(`/coralOpenExternal/.test(String(window.open))`));
            const clear = () => ev(`window.__ext.length = 0; window.__webview.length = 0; document.getElementById('dropbox-share-dialog')?.close?.(); true`);

            console.log(`${tag}: Open in Dropbox in a file's Share menu`);
            await clear();
            await ev(`(async () => { const m = await import(${S} + 'artifact_sharing.js'); const d = document.createElement('div'); d.id = 'open-app-host'; document.body.append(d); m.artifactSharing(d, { footer: true });
                const b = d.querySelector('[data-share="dropbox-open"]'); b.dataset.url = '${IN_DROPBOX}'; b.hidden = false; b.click(); })(); true`);
            await waitFor(`window.__ext.length + window.__webview.length > 0`, 'Open in Dropbox to go somewhere', 6000);
            check(`${tag}: Open in Dropbox opens the system browser, not the webview`, await ev(`window.__ext.length === 1 && window.__ext[0] === '${IN_DROPBOX}' && window.__webview.length === 0`), await went());
            await ev(`document.getElementById('open-app-host')?.remove(); true`);

            console.log(`${tag}: Connect Dropbox in the Share dialog`);
            await clear();
            await ev(`(async () => { const m = await import(${S} + 'dropbox_share.js'); m.openShareDialog({ hex: '${H3}', filename: 'release-plan.md', opener: document.body }); })(); true`);
            await waitFor(`[...document.querySelectorAll('#dropbox-share-dialog[open] .modal-footer button')].some(b => /Connect Dropbox/.test(b.textContent))`, 'Connect Dropbox', 8000);
            await press('/Connect Dropbox/');
            await waitFor(`window.__ext.length + window.__webview.length > 0`, "Dropbox's sign-in to go somewhere", 6000);
            check(`${tag}: Dropbox's sign-in opens the system browser, not the webview`, await ev(`window.__ext.length === 1 && window.__ext[0] === '${AUTH}' && window.__webview.length === 0`), await went());

            console.log(`${tag}: the Hub's page from the Share dialog`);
            await clear();
            await ev(`window.__hub = { offered: true, url: '${HUB}', flagged: false }; true`);
            await ev(`(async () => { const m = await import(${S} + 'dropbox_share.js'); m.openShareDialog({ hex: '${H3}', filename: 'release-plan.md', opener: document.body }); })(); true`);
            await waitFor(`/Through Coral Hub/.test(document.getElementById('dropbox-share-dialog')?.textContent || '')`, 'the Hub view', 8000);
            const hubButton = await ev(`(() => { const b = [...document.querySelectorAll('#dropbox-share-dialog button')].find(b => /Coral Hub/.test(b.textContent)); if (b) b.click(); return b ? b.textContent : ''; })()`);
            await waitFor(`window.__ext.length + window.__webview.length > 0`, 'the Hub link to go somewhere', 6000);
            check(`${tag}: "${hubButton}" opens the Hub's page in the system browser, not the webview`, await ev(`window.__ext.length === 1 && window.__ext[0] === '${HUB}' && window.__webview.length === 0`), await went());
            await ev(`window.__hub = null; true`);

            console.log(`${tag}: a same-origin open without _blank stays the webview's`);
            await clear();
            await ev(`window.open('/agents', 'coral-pop'); true`);
            check(`${tag}: a same-origin named window is left to the webview`, await ev(`window.__ext.length === 0 && window.__webview[0] === '/agents coral-pop'`), await went());
            await clear();
        }
    } finally { await client.close(); }
    if (results.some(r => !r)) { console.error(`${results.filter(r => !r).length} of ${results.length} failed`); process.exit(1); }
    console.log(`\nAll ${results.length} app-window window.open checks passed`);
})().catch(e => { console.error(e); process.exit(1); });
