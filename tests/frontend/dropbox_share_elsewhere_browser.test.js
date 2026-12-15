// Share via Dropbox from a page that is not on 127.0.0.1 (task #26566, the Operator's photo: "It should say open in your browser or something"), at 1280 and 390. The server refuses to start a sign-in there
// (open_on_127: its callback and cookie are on 127.0.0.1), and the dialog no longer says so in red. Where the person is decides the one button:
//   the app window (the open-external bridge is there): "Open in your browser" opens http://127.0.0.1:<port>/?share_file=<hex> in the system browser, never in the window, and closes the dialog;
//   a browser on this computer (localhost or 127.0.0.1): "Continue at 127.0.0.1" goes there, and the page it lands on opens Share on the same file at once, with the flag taken out of the address;
//   any other address (another computer, a LAN or tailnet address): "Copy link" copies that link, to open on the computer Coral runs on.
// Each: a calm line, no red text, one primary button 44 px tall at 390, the link folded under a closed Details, and the link is the fixed scheme and host, the port and the flag only (Security Reviewer).
// Every server answer is the page's own fetch (no Dropbox call, no live sign-in). Screenshots go to CORAL_SCREENSHOT_DIR (taken before the checks, so the base leaves its red line's shot).
const fs = require('node:fs');
const path = require('node:path');
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;
const { H3, STUB } = require('./helpers/artifact_versions_stub');
const { coralReady } = require('./helpers/wait');
const { PROVIDERS_STUB } = require('./helpers/share_providers_stub');
const S = `(window.__coralStatic || '/static/')`;
const PORT = new URL(BASE).port;
const LINK = `http://127.0.0.1:${PORT}/?share_file=${H3}`;

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const results = [];
    const check = (label, cond, detail) => { results.push(!!cond); console.log(`[${cond ? 'PASS' : 'FAIL'}] ${label}${detail !== undefined ? ' - ' + detail : ''}`); };
    const shot = async name => { const d = process.env.CORAL_SCREENSHOT_DIR; if (!d) return; fs.mkdirSync(d, { recursive: true }); fs.writeFileSync(path.join(d, `${name}.png`), Buffer.from((await Page.captureScreenshot({ format: 'png' })).data, 'base64')); };
    const press = re => ev(`(() => { const b = [...document.querySelectorAll('#dropbox-share-dialog .modal-footer button')].find(b => ${re}.test(b.textContent)); if (b) b.click(); return !!b; })()`);
    const look = () => ev(`(() => { const d = document.getElementById('dropbox-share-dialog'), say = d.querySelector('.dropbox-share-say'), det = d.querySelector('.dropbox-share-elsewhere-more');
        const prim = [...d.querySelectorAll('.modal-footer .btn-primary')];
        return { line: d.querySelector('.dropbox-share-elsewhere')?.textContent || '', red: !!say && !say.hidden && !!say.textContent.trim(), primary: prim.map(b => b.textContent.trim()), h: prim.map(b => Math.round(b.getBoundingClientRect().height)),
            detOpen: det ? det.open : null, link: det?.querySelector('code')?.textContent || '', sumH: det ? Math.round(det.querySelector('summary').getBoundingClientRect().height) : 0, wide: document.documentElement.scrollWidth > innerWidth + 1 }; })()`);
    const stubPage = () => ev(`(() => { const inner = window.fetch; window.__opened = []; window.__ext = [];
        window.open = (...a) => { window.__opened.push(a); return null; };
        const json = (o, s) => Promise.resolve(new Response(JSON.stringify(o), { status: s || 200, headers: { 'Content-Type': 'application/json' } }));
        window.fetch = (u, o) => { const p = new URL(String(u), location.origin).pathname, m = (o && o.method) || 'GET';
            if (p === '/api/dropbox/share/${H3}' && m === 'GET') return json({ connected: false });
            if (p === '/api/dropbox/connect' && m === 'POST') return json({ code: 'open_on_127', error: 'Open Coral at http://127.0.0.1:${PORT} to connect Dropbox' }, 409);
            return inner(u, o); };
        return true; })()`);
    const openAndConnect = async () => {
        await ev(`document.getElementById('dropbox-share-dialog')?.close?.(); (async () => { const m = await import(${S} + 'dropbox_share.js'); m.openShareDialog({ hex: '${H3}', filename: 'release-plan.md', opener: document.body }); })(); true`);
        await waitFor(`[...document.querySelectorAll('#dropbox-share-dialog[open] .modal-footer button')].some(b => /Connect Dropbox/.test(b.textContent))`, 'Connect Dropbox', 8000);
        await press('/Connect Dropbox/');
        await waitFor(`!!document.querySelector('#dropbox-share-dialog .dropbox-share-elsewhere') || (document.querySelector('#dropbox-share-dialog .dropbox-share-say') && !document.querySelector('#dropbox-share-dialog .dropbox-share-say').hidden)`, 'the answer to a refused start', 6000);
    };
    const common = (t, l, button) => {
        check(`${t}: a calm line, no red text`, !!l.line && !l.red, JSON.stringify(l));
        check(`${t}: one primary button, "${button}"`, l.primary.length === 1 && l.primary[0] === button, JSON.stringify(l.primary));
        check(`${t}: the link is folded under a closed Details, and is the fixed host, the port and the flag only`, l.detOpen === false && l.link === LINK && l.sumH >= 44, JSON.stringify({ detOpen: l.detOpen, link: l.link, sumH: l.sumH }));
        check(`${t}: nothing is wider than the page`, !l.wide);
    };
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        await Emulation.setEmulatedMedia({ features: [{ name: 'prefers-color-scheme', value: 'dark' }] });
        for (const [w, h, mobile] of [[1280, 820, false], [390, 844, true]]) {
            const tag = `${w}px`;
            await Emulation.setDeviceMetricsOverride({ width: w, height: h, deviceScaleFactor: 1, mobile }); await Emulation.setTouchEmulationEnabled({ enabled: mobile });
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install();
            await coralReady(ev); await ev(PROVIDERS_STUB); await ev(STUB); await stubPage();

            // the app window, where the Operator was: the bridge opens the system browser
            await ev(`window._coralOpenExternal = u => { window.__ext.push(u); }; true`);
            await openAndConnect();
            await shot(`share-elsewhere-app-${w}`);
            let l = await look();
            common(`${tag}/app`, l, 'Open in your browser');
            check(`${tag}/app: the line says it connects in the browser`, l.line === 'Dropbox connects in your browser.', l.line);
            if (mobile) check(`${tag}/app: the button is 44 px tall`, l.h.every(x => x >= 44), JSON.stringify(l.h));
            await press('/^Open in your browser$/');
            await waitFor(`window.__ext.length === 1`, 'the bridge call', 4000);
            check(`${tag}/app: it opens that link through the bridge, not in the window, and closes the dialog`, await ev(`window.__ext[0] === ${JSON.stringify(LINK)} && window.__opened.length === 0 && !document.getElementById('dropbox-share-dialog').open`), await ev(`JSON.stringify(window.__ext)`));
            await ev(`delete window._coralOpenExternal; true`);

            // another computer (a LAN address): the link is copied, to open where Coral runs
            await ev(`(async () => { const m = await import(${S} + 'dropbox_share.js'); window.__host = m.place.host; m.place.host = () => '192.168.1.50'; window.__copied = '';
                Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: t => { window.__copied = t; return Promise.resolve(); } } }); })(); true`);
            await openAndConnect();
            await shot(`share-elsewhere-other-${w}`);
            l = await look();
            common(`${tag}/other`, l, 'Copy link');
            check(`${tag}/other: the line says it connects on the computer Coral runs on`, l.line === 'Dropbox connects on the computer Coral runs on. Open this link there.', l.line);
            await press('/^Copy link$/');
            await waitFor(`window.__copied !== ''`, 'the copy', 4000);
            check(`${tag}/other: Copy link copies that link and says so`, await ev(`window.__copied === ${JSON.stringify(LINK)} && [...document.querySelectorAll('#dropbox-share-dialog .modal-footer button')].some(b => b.textContent === 'Copied')`), await ev(`window.__copied`));
            await ev(`(async () => { const m = await import(${S} + 'dropbox_share.js'); m.place.host = window.__host; })(); true`);

            // a browser on this computer: Continue at 127.0.0.1, and the page there opens Share on the same file
            await openAndConnect();
            await shot(`share-elsewhere-browser-${w}`);
            l = await look();
            common(`${tag}/browser`, l, 'Continue at 127.0.0.1');
            check(`${tag}/browser: the line names the address`, l.line === 'Dropbox connects at 127.0.0.1, the address Coral signs in from.', l.line);
            const loaded = Page.loadEventFired();
            await press('/^Continue at 127/');
            await loaded; await install(); await coralReady(ev);
            await waitFor(`!!document.querySelector('#dropbox-share-dialog[open]')`, 'Share open on the page it lands on', 10000);
            check(`${tag}/browser: it lands on 127.0.0.1 with Share open, and the flag is taken out of the address`, await ev(`location.host === '127.0.0.1:${PORT}' && location.search === '' && !!document.querySelector('#dropbox-share-dialog[open]')`), await ev(`location.href`));
        }
    } finally { await client.close(); }
    if (results.some(r => !r)) { console.error(`${results.filter(r => !r).length} of ${results.length} failed`); process.exit(1); }
    console.log(`\nAll ${results.length} share-elsewhere checks passed`);
})().catch(e => { console.error(e); process.exit(1); });
