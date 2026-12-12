// Task #23582 (beta walk 8, departure 10 and 11): on an HTML app review, More > Open in new tab showed the raw HTML and Download put nothing in the browser's download list.
// Through the real server and a real stand-in agent's upload: the new tab renders the page (a button, not its markup) under the in-dialog preview's own sandbox and CSP (no script unless the viewer
// is running them; then the policy the trusted preview's frame has: no request of any kind, an opaque origin), and Download is a download the browser starts and saves with the file's bytes.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { connect } = require('./agent_view_harness');
const { launchStandIn } = require('./helpers/stand_in_agent');
const { removeBoards } = require('./helpers/board_cleanup');
const { coralReady } = require('./helpers/wait');
const BASE = require('./test_base').BASE;

const APP = '<!doctype html><html><head><meta charset="utf-8"><title>Tide app</title><style>#go{color:rgb(1,2,3)}</style></head><body><h1>Tide app</h1><button id="go">Plan a walk</button><script>document.getElementById("go").dataset.ran="yes";</script></body></html>\n';

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const B = 'htmltab-' + Date.now().toString(36); let author; const dl = fs.mkdtempSync(path.join(os.tmpdir(), 'html-dl-'));
    const httpJson = async (method, p, body, headers = {}) => { const r = await fetch(BASE + p, { method, headers: { 'Content-Type': 'application/json', ...headers }, body: body === undefined ? undefined : JSON.stringify(body) }); return { status: r.status, data: await r.json().catch(() => ({})) }; };
    const problems = [], check = (ok, what) => { if (!ok) problems.push(what); };
    const S = `(window.__coralStatic || '/static/')`;
    try {
        assert.ok(process.env.CORAL_TEST_DATA_DIR, 'isolated runner only');
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        await Emulation.setDeviceMetricsOverride({ width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
        await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev, 'startup', 'liveList', 'liveListLoaded', 'settings');
        author = await launchStandIn(httpJson, { displayName: 'App Writer' }); assert.ok(author.sid && author.token, 'real stand-in agent token');
        const live = await (await fetch(BASE + '/api/sessions/live')).json(); const me = (Array.isArray(live) ? live : live.sessions || []).find(s => s.session_id === author.sid); assert.ok(me);
        assert.ok((await httpJson('POST', `/api/board/${B}/subscribe`, { subscriber_id: 'App Writer', job_title: 'Writer', session_name: `${me.agent_type}-${author.sid}` })).status < 300);
        const up = await fetch(BASE + `/api/agent/artifacts?session_id=${author.sid}`, { method: 'POST', headers: { 'X-Coral-Session-Token': author.token, 'Content-Type': 'application/octet-stream', 'X-Artifact-Name': 'tide-app.html', 'X-Artifact-Media-Type': 'text/html' }, body: Buffer.from(APP) });
        const data = await up.json(); assert.equal(up.status, 201, JSON.stringify(data)); const hex = String(data.digest || data.hex || data.id || '').replace(/^sha256:/, '');
        await ev(`import(${S} + 'artifact_viewer.js').then(v => v.openArtifactViewer('${hex}', { board: '${B}', server: 'local', filename: 'tide-app.html', mediaType: 'text/html' })).then(() => true)`);
        await waitFor(`(() => { const n = document.querySelector('#artifact-viewer .artifact-viewer-newtab'); return !!n && !n.hidden && !!n.getAttribute('href'); })()`, 'the viewer to offer Open in new tab', 15000);
        const hrefs = await ev(`(() => { const d = document.getElementById('artifact-viewer'); return { tab: d.querySelector('.artifact-viewer-newtab').href, dl: d.querySelector('.artifact-viewer-download').href, scriptsItem: d.querySelector('.artifact-viewer-scripts-item').hidden }; })()`);
        console.log('links: ' + JSON.stringify(hrefs));
        // what each link gives a browser: the bytes the new tab gets, as response headers and as the page it draws
        const asked = url => ev(`fetch(${JSON.stringify(url)}).then(async r => ({ type: r.headers.get('content-type'), disp: r.headers.get('content-disposition'), csp: r.headers.get('content-security-policy'), nosniff: r.headers.get('x-content-type-options'), text: await r.text() }))`);
        const tab = await asked(hrefs.tab);
        const trust = on => ev(`fetch('/api/artifacts/${hex}/trust-preview', { method: '${on ? 'PUT' : 'DELETE'}' }).then(r => r.json())`); // the dialog's "Allow scripts": the owner trusts this exact version
        await trust(true); const tabScripts = await asked(hrefs.tab);
        check(/^text\/html/.test(tab.type || ''), `the new tab is served as a page (text/html), not as text: ${tab.type}`);
        check(/^inline/.test(tab.disp || ''), `the new tab shows the file: ${tab.disp}`);
        check(/(^|;\s*)sandbox(;|$)/.test(tab.csp || '') && !/allow-same-origin/.test(tab.csp || ''), `the page is sandboxed, an opaque origin: ${tab.csp}`);
        check(!/allow-scripts/.test(tab.csp || '') && !/script-src/.test(tab.csp || '') && /default-src 'none'/.test(tab.csp || ''), `no script runs unless the owner trusted this version, as in the dialog: ${tab.csp}`);
        check(tab.nosniff === 'nosniff', 'nosniff');
        check(/allow-scripts/.test(tabScripts.csp || '') && !/allow-same-origin/.test(tabScripts.csp || '') && /connect-src 'none'/.test(tabScripts.csp || '') && /form-action 'none'/.test(tabScripts.csp || ''), `trusted: the trusted preview's own policy (no request, no form, an opaque origin): ${tabScripts.csp}`);
        check(tab.text === APP, 'the bytes are the file\'s own');
        // the tab as a browser draws it: a button on a page, its style applied; the script runs only with scripts on
        const tabOf = async (url) => { const { targetId } = await client.Target.createTarget({ url: 'about:blank' }); const t = await require('./helpers/cdp')({ port: Number(process.env.CDP_PORT || 9222), target: targetId }); await Promise.all([t.Page.enable(), t.Runtime.enable()]); await t.Page.navigate({ url }); await t.Page.loadEventFired();
            const r = await t.Runtime.evaluate({ expression: `JSON.stringify({ type: document.contentType, button: !!document.getElementById('go'), color: document.getElementById('go') && getComputedStyle(document.getElementById('go')).color, ran: document.getElementById('go') && document.getElementById('go').dataset.ran || '', origin: String(window.origin), raw: document.body.innerText.includes('<button') })`, returnByValue: true }); await t.close(); await client.Target.closeTarget({ targetId }); return JSON.parse(r.result.value); };
        await trust(false); const plain = await tabOf(hrefs.tab); await trust(true); const live2 = await tabOf(hrefs.tab);
        console.log('tab: ' + JSON.stringify(plain) + ' scripts: ' + JSON.stringify(live2));
        check(plain.button && !plain.raw && plain.type === 'text/html', `the tab draws the app (a button), not its markup: ${JSON.stringify(plain)}`);
        check(plain.color === 'rgb(1, 2, 3)', `its own style applies: ${JSON.stringify(plain)}`);
        check(plain.ran === '', `no script ran in the default tab: ${JSON.stringify(plain)}`);
        check(live2.button && live2.ran === 'yes' && live2.origin === 'null', `with scripts on it runs, in an opaque origin: ${JSON.stringify(live2)}`);
        // Download: the browser starts a download and saves the file
        await client.Browser.setDownloadBehavior({ behavior: 'allowAndName', downloadPath: dl, eventsEnabled: true });
        fs.writeFileSync(path.join(dl, 'stray.crdownload'), 'Cr24 a stray file of the browser\'s own (task #26009: a .crdownload on 12-03, a .crx on 12-12), not the download this suite started'); // the folder is the browser's: the suite reads only the file its own download names
        let began = null, done = null; client.Browser.downloadWillBegin(e => { if (/tide-app\.html$/.test(e.suggestedFilename || '')) began = e; }); client.Browser.downloadProgress(e => { if (began && e.guid === began.guid && e.state === 'completed') done = e; });
        await ev(`document.querySelector('#artifact-viewer .artifact-viewer-more').getAttribute('aria-expanded') === 'true' || document.querySelector('#artifact-viewer .artifact-viewer-more').click(); true`);
        await ev(`document.querySelector('#artifact-viewer .artifact-viewer-download').click(); true`);
        await waitFor('true', 'tick'); for (let i = 0; i < 80 && !began; i++) await new Promise(r => setTimeout(r, 100));
        check(!!began, 'Download starts a download in the browser');
        for (let i = 0; i < 100 && !done; i++) await new Promise(r => setTimeout(r, 100));
        check(!!done, 'the download completes');
        const saved = began && done && fs.existsSync(path.join(dl, began.guid)) ? [fs.readFileSync(path.join(dl, began.guid), 'utf8')] : []; // allowAndName saves it under its guid
        check(saved.length === 1 && saved[0] === APP, `the downloaded file is the app's bytes: ${JSON.stringify(saved).slice(0, 120)}; began ${began && began.suggestedFilename}`);
        check(!began || /tide-app\.html$/.test(began.suggestedFilename || ''), `saved under its own name: ${began && began.suggestedFilename}`);
        await trust(false);
        assert.deepEqual(problems, [], 'HTML in a new tab and Download:\n  ' + problems.join('\n  '));
        console.log('PASS Open in new tab draws an HTML app under the preview\'s sandbox, and Download saves it');
    } finally { try { await author?.stop(); } catch {} try { await removeBoards(ev, [B]); } catch {} fs.rmSync(dl, { recursive: true, force: true }); await client.close(); }
})().catch(e => { console.error(e); process.exit(1); });
