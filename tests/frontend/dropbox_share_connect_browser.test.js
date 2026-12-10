// Connect Dropbox in the Share via Dropbox dialog (#24296, the Operator: "Put the oauth for dropbox directly here"), at 1280 and 390. With no Dropbox connected
// here and no Coral Hub view, the dialog offers Connect Dropbox; it starts the same sign-in as Settings (POST /api/dropbox/connect), opens Dropbox's page only,
// and reads /api/dropbox/status until the sign-in ends: connected, the dialog goes on to the share step for the same file; cancelled or denied, it says so and
// stays open with Connect again; closed, it stops reading. A refused start (no app key, not on 127.0.0.1) is said in the dialog. Coral Hub's view is unchanged.
// Every server answer is the page's own fetch (no Dropbox call, no live sign-in). Screenshots go to CORAL_SCREENSHOT_DIR (the "before" shot is taken before
// the checks, so this suite on main leaves the old dialog's shot). Drives Chrome over CDP through agent_view_harness.js against the isolated dev server.
const fs = require('node:fs');
const path = require('node:path');
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;
const { H3, STUB } = require('./helpers/artifact_versions_stub');
const { coralReady } = require('./helpers/wait');
const { PROVIDERS_STUB } = require('./helpers/share_providers_stub');
const S = `(window.__coralStatic || '/static/')`;
const AUTH = 'https://www.dropbox.com/oauth2/authorize?client_id=test&state=s1';

(async () => {
    const { client, Page, Emulation, ev, waitFor, sleep, PRELOAD, install } = await connect();
    const results = [];
    const check = (label, cond, detail) => { results.push(!!cond); console.log(`[${cond ? 'PASS' : 'FAIL'}] ${label}${detail !== undefined ? ' - ' + detail : ''}`); };
    const shot = async name => { const d = process.env.CORAL_SCREENSHOT_DIR; if (!d) return; await sleep(300); /* sleep-ok: a screenshot waits out transitions */ fs.mkdirSync(d, { recursive: true }); fs.writeFileSync(path.join(d, `${name}.png`), Buffer.from((await Page.captureScreenshot({ format: 'png' })).data, 'base64')); };
    const text = () => ev(`document.getElementById('dropbox-share-dialog')?.textContent || ''`);
    const hasButton = re => ev(`[...document.querySelectorAll('#dropbox-share-dialog .modal-footer button')].some(b => ${re}.test(b.textContent))`);
    // Each line's text starts where the title starts (task #24315: at 390 the body's own 24 px sat inside the phone dialog's 16 px, and the red line had no edge at all)
    const edges = sel => ev(`(() => { const t = document.getElementById('dropbox-share-title').getBoundingClientRect().left; return [...document.querySelectorAll(${JSON.stringify(sel)})].filter(e => !e.hidden && e.textContent.trim()).map(e => { const r = document.createRange(); r.selectNodeContents(e); return Math.round(r.getClientRects()[0].left - t); }); })()`);
    const press = re => ev(`(() => { const b = [...document.querySelectorAll('#dropbox-share-dialog .modal-footer button')].find(b => ${re}.test(b.textContent)); if (b) b.click(); return !!b; })()`);
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        await Emulation.setEmulatedMedia({ features: [{ name: 'prefers-color-scheme', value: 'dark' }] });
        for (const [w, h, mobile] of [[1280, 820, false], [390, 844, true]]) {
            const tag = `${w}px`;
            await Emulation.setDeviceMetricsOverride({ width: w, height: h, deviceScaleFactor: 1, mobile }); await Emulation.setTouchEmulationEnabled({ enabled: mobile });
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install();
            await coralReady(ev); await ev(PROVIDERS_STUB);
            await ev(STUB);
            await ev(`(() => { const inner = window.fetch; window.__calls = []; window.__opened = [];
                window.open = (...a) => { window.__opened.push(a); return null; };
                Object.assign(window, { __connected: false, __pending: false, __hub: null, __connectErr: null });
                const json = (o, s) => Promise.resolve(new Response(JSON.stringify(o), { status: s || 200, headers: { 'Content-Type': 'application/json' } }));
                window.fetch = (u, o) => { const p = new URL(String(u), location.origin).pathname, m = (o && o.method) || 'GET';
                    if (p === '/api/dropbox/share/${H3}' && m === 'GET') { window.__calls.push(m + ' ' + p);
                        if (!window.__connected) return json(window.__hub ? { connected: false, hub: window.__hub } : { connected: false });
                        return json({ connected: true, name: 'release-plan.md', size: 2048, version: 3, can_expire: true, team: '', secret: false, folder: '/Shared from Coral/t', shares: [] }); }
                    if (p === '/api/dropbox/connect' && m === 'POST') { window.__calls.push(m + ' ' + p);
                        if (window.__connectErr) return json(window.__connectErr, 409);
                        window.__pending = true; return json({ authorize_url: '${AUTH}' }); }
                    if (p === '/api/dropbox/status' && m === 'GET') { window.__calls.push(m + ' ' + p); return json({ connected: window.__connected, signin_pending: window.__pending }); }
                    if (p === '/api/dropbox/share-chat/demo/preview' && m === 'POST') { window.__calls.push(m + ' ' + p);
                        return json(window.__connected ? { connected: true, name: 'chat.md', size: 10, included: 2, left_out: 0, text: 'hi', hash: 'h' } : { connected: false }); }
                    return inner(u, o); };
                return true; })()`);
            const reset = (o) => ev(`Object.assign(window, { __connected: false, __pending: false, __hub: null, __connectErr: null }, ${JSON.stringify(o || {})}); window.__calls = []; window.__opened = []; true`);
            const open = async (o) => {
                await reset(o);
                await ev(`document.getElementById('dropbox-share-dialog')?.close?.(); (async () => { const m = await import(${S} + 'dropbox_share.js'); m.openShareDialog({ hex: '${H3}', filename: 'release-plan.md', opener: document.body }); })(); true`);
                await waitFor(`!!document.querySelector('#dropbox-share-dialog[open] .modal-body') && !/Reading your Dropbox/.test(document.getElementById('dropbox-share-dialog').textContent)`, 'the dialog', 8000);
            };

            console.log(`${tag}: not connected`);
            await open();
            await shot(`share-connect-${w}-1-not-connected`);
            check(`${tag}: the dialog offers Connect Dropbox as its primary button`, await ev(`/Connect Dropbox/.test(document.querySelector('#dropbox-share-dialog .modal-footer .btn-primary')?.textContent || '')`));
            check(`${tag}: Cancel is there too`, await hasButton('/^Cancel$/'));
            check(`${tag}: says Dropbox opens in a new tab`, /opens in a new tab/.test(await text()));
            const lines = await edges('#dropbox-share-dialog .modal-body > p');
            check(`${tag}: the first line and the hint start at the title's left edge`, lines.length === 2 && lines.every(d => Math.abs(d) <= 1), JSON.stringify(lines));
            check(`${tag}: no sideways scroll`, await ev(`document.documentElement.scrollWidth <= innerWidth + 1`));
            check(`${tag}: the footer fits the dialog`, await ev(`(() => { const d = document.getElementById('dropbox-share-dialog').getBoundingClientRect(); return [...document.querySelectorAll('#dropbox-share-dialog .modal-footer button')].every(b => { const r = b.getBoundingClientRect(); return r.left >= d.left - 1 && r.right <= d.right + 1; }); })()`));

            console.log(`${tag}: connect, then allowed`);
            await press('/Connect Dropbox/');
            await waitFor(`/Waiting for you to click Allow/.test(document.getElementById('dropbox-share-dialog').textContent)`, 'the waiting step', 6000);
            check(`${tag}: Connect is the Settings sign-in call`, (await ev(`JSON.stringify(window.__calls.filter(c => c.startsWith('POST')))`)) === JSON.stringify(['POST /api/dropbox/connect']));
            check(`${tag}: only Dropbox's sign-in page opens, in a new tab`, (await ev(`JSON.stringify(window.__opened)`)) === JSON.stringify([[AUTH, '_blank', 'noopener']]), await ev(`JSON.stringify(window.__opened)`));
            check(`${tag}: the same page is offered as a link`, await ev(`[...document.querySelectorAll('#dropbox-share-dialog a')].some(a => a.href === '${AUTH}' && a.target === '_blank' && /noopener/.test(a.rel))`));
            await shot(`share-connect-${w}-2-waiting`);
            await ev(`window.__pending = false; window.__connected = true; true`);
            await waitFor(`!!document.querySelector('#dropbox-share-dialog[open] #dropbox-share-name')`, 'the share step after connecting', 8000);
            check(`${tag}: the share step is for the same file`, (await ev(`document.getElementById('dropbox-share-name').value`)) === 'release-plan.md' && /Share release-plan\.md via Dropbox/.test(await ev(`document.getElementById('dropbox-share-title').textContent`)));
            check(`${tag}: the dialog stayed open (no start over)`, await ev(`document.getElementById('dropbox-share-dialog').open`));
            await shot(`share-connect-${w}-3-connected`);

            console.log(`${tag}: cancelled or denied`);
            await open();
            await press('/Connect Dropbox/');
            await waitFor(`/Waiting for you to click Allow/.test(document.getElementById('dropbox-share-dialog').textContent)`, 'the waiting step', 6000);
            await ev(`window.__pending = false; true`); // Dropbox answered access_denied, or the tab was closed and the flow ended
            await waitFor(`/cancelled or didn't finish/.test(document.getElementById('dropbox-share-dialog').textContent)`, 'the cancelled message', 8000);
            check(`${tag}: a denied sign-in is said and the dialog stays open`, await ev(`document.getElementById('dropbox-share-dialog').open`));
            check(`${tag}: Connect Dropbox is offered again`, await hasButton('/Connect Dropbox/'));
            const said = await edges('#dropbox-share-dialog .dropbox-share-say');
            check(`${tag}: the cancelled line starts at the title's left edge`, said.length === 1 && Math.abs(said[0]) <= 1, JSON.stringify(said));
            await shot(`share-connect-${w}-4-denied`);

            console.log(`${tag}: closed while waiting`);
            await open();
            await press('/Connect Dropbox/');
            await waitFor(`/Waiting for you to click Allow/.test(document.getElementById('dropbox-share-dialog').textContent)`, 'the waiting step', 6000);
            await ev(`document.getElementById('dropbox-share-dialog').close(); window.__n = window.__calls.length; true`);
            await sleep(2500); // sleep-ok: proves nothing more is read once the dialog is closed (the reading runs every second)
            check(`${tag}: closing stops the status reads`, await ev(`window.__calls.length === window.__n`), await ev(`JSON.stringify(window.__calls.slice(window.__n))`));

            console.log(`${tag}: refused starts`);
            await open({ __connectErr: { code: 'no_app_key', error: 'Add your Dropbox app key to connect' } });
            await press('/Connect Dropbox/');
            await waitFor(`/needs a Dropbox app key/.test(document.getElementById('dropbox-share-dialog').textContent)`, 'the no-key message', 6000);
            check(`${tag}: no app key: says where to add it, opens nothing`, (await ev(`window.__opened.length`)) === 0 && /Settings, Storage and cleanup/.test(await text()));
            await open({ __connectErr: { code: 'open_on_127', error: 'Open Coral at http://127.0.0.1:8462 to connect Dropbox' } });
            await press('/Connect Dropbox/');
            await waitFor(`/127\\.0\\.0\\.1:8462/.test(document.getElementById('dropbox-share-dialog').textContent)`, 'the 127.0.0.1 message', 6000);
            check(`${tag}: not on 127.0.0.1: says where to open Coral`, (await ev(`window.__opened.length`)) === 0);

            console.log(`${tag}: Coral Hub holds the connection`);
            await open({ __hub: { offered: true, url: `https://hub.example.test/dropbox/share/srv_1/${H3}`, flagged: false } });
            check(`${tag}: the Hub view stays as it was, with no Connect Dropbox`, /Through Coral Hub/.test(await text()) && !(await hasButton('/Connect Dropbox/')));

            console.log(`${tag}: a chat`);
            await reset();
            await ev(`document.getElementById('dropbox-share-dialog')?.close?.(); (async () => { const m = await import(${S} + 'dropbox_share.js'); m.openChatShareDialog({ project: 'demo', ids: [1, 2], opener: document.body }); })(); true`);
            await waitFor(`!!document.querySelector('#dropbox-share-dialog[open]') && /Connect Dropbox/.test(document.getElementById('dropbox-share-dialog').textContent) && !/Making the page/.test(document.getElementById('dropbox-share-dialog').textContent)`, 'the chat dialog', 8000);
            check(`${tag}: a chat offers Connect Dropbox too`, await hasButton('/Connect Dropbox/'));
            await press('/Connect Dropbox/');
            await waitFor(`/Waiting for you to click Allow/.test(document.getElementById('dropbox-share-dialog').textContent)`, 'the chat waiting step', 6000);
            await ev(`window.__pending = false; window.__connected = true; true`);
            await waitFor(`!!document.querySelector('#dropbox-share-dialog[open] .dropbox-share-preview')`, 'the chat share step after connecting', 8000);
            check(`${tag}: a chat goes on to its preview and form`, await ev(`!!document.getElementById('dropbox-share-name')`));
            await ev(`document.getElementById('dropbox-share-dialog').close(); true`);
        }
    } finally { await client.close(); }
    if (results.some(r => !r)) { console.error(`${results.filter(r => !r).length} of ${results.length} failed`); process.exit(1); }
    console.log(`\nAll ${results.length} Connect Dropbox in the share dialog checks passed`);
})().catch(e => { console.error(e); process.exit(1); });
