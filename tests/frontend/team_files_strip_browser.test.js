// #15154, as the Artifacts tab of mock v4 shows it: no folder strip above the table; Copy folder path and Download the N files listed (zip) are in the toolbar More menu, and on a phone More starts with Search and filters.
// Real stored files uploaded by a stood-in terminal session of a real board on the isolated dev server (removed again); the folder is stood in (fetch of the team record) and the saved file is caught at the download click, then read back by Python zipfile.
const assert = require('node:assert/strict');
const os = require('node:os');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('./helpers/child_process');
const { connect } = require('./agent_view_harness');
const { removeBoards, killSessions } = require('./helpers/board_cleanup');
const BASE = require('./test_base').BASE;
const { coralReady } = require('./helpers/wait');
const { safePaused } = require('./helpers/paused');

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const B = 'tf-' + Date.now().toString(36);
    const api = (method, p, body, headers) => ev(`fetch(${JSON.stringify(p)}, { method: ${JSON.stringify(method)}, headers: ${JSON.stringify(headers || { 'Content-Type': 'application/json' })}, body: ${body === undefined ? 'undefined' : typeof body === 'string' ? JSON.stringify(body) : JSON.stringify(JSON.stringify(body))} }).then(async r => ({ status: r.status, body: await r.json().catch(() => null) }))`);
    let sid = null, sname = null;
    const members = []; // the agents newMember launches: each is killed in the finally, before its board is removed (#18904)
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        await Emulation.setDeviceMetricsOverride({ width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
        await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install();
        await coralReady(ev, 'startup', 'liveList', 'liveListLoaded', 'settings');
        const launch = await api('POST', '/api/sessions/launch', { working_dir: os.tmpdir(), agent_type: 'terminal', display_name: 'Files QA' });
        sid = launch.body.session_id; sname = launch.body.session_name || launch.body.name; assert.ok(sid, JSON.stringify(launch));
        assert.ok((await api('POST', `/api/board/${B}/subscribe`, { subscriber_id: 'Files QA', job_title: 'Backend Dev', session_name: sname })).status < 300);
        const up = async (name, text, type, as = sid) => { const r = await api('POST', `/api/agent/artifacts?session_id=${as}`, text, { 'X-Artifact-Name': name, 'X-Artifact-Media-Type': type }); assert.equal(r.status, 201, JSON.stringify(r)); return /[a-f0-9]{64}/.exec(r.body.uri)[0]; };
        await up('index.html', '<h1>Flashcards</h1><script src="app.js"></script>', 'text/html');
        await up('app.js', 'console.log("flashcards " + Date.now());', 'text/javascript');
        await up('README.md', '# Flashcards\nOpen index.html', 'text/markdown');
        // the folder of the team's record, and every file the page saves is kept here instead of going to a download
        await ev(`window.__saved = []; window.__blobs = new Map(); const mk = URL.createObjectURL; URL.createObjectURL = b => { const u = mk.call(URL, b); window.__blobs.set(u, b); return u; }; (() => { const R = window.fetch; window.fetch = (u, o) => String(u).includes('/api/teams/detail/') ? new Promise(res => setTimeout(() => res(new Response(JSON.stringify({ working_dir: '/Users/me/Coral/${B}' }), { status: 200, headers: { 'Content-Type': 'application/json' } })), window.__detailDelay || 0)) : R(u, o); const click = HTMLAnchorElement.prototype.click; HTMLAnchorElement.prototype.click = function () { if (this.download && /^blob:/.test(this.href)) { const a = this, blob = window.__blobs.get(a.href); blob.arrayBuffer().then(b => { window.__saved.push({ name: a.download, b64: btoa(String.fromCharCode(...new Uint8Array(b))) }); }); return; } return click.call(this); }; window.__copied = []; navigator.clipboard.writeText = async t => { window.__copied.push(t); }; })(); true`); // sleep-ok: the team record answer is held on purpose, to see the page before it comes
        // mock v4: no folder strip above the table; the folder actions are in the toolbar More menu
        await ev(`window.__detailDelay = 0; window.openTeamPage(${JSON.stringify(B)}, { tab: 'artifacts' }); true`);
        await waitFor(`document.querySelectorAll('#team-panel-artifacts [data-artifact-id]').length === 3`, 'the three files', 15000);
        assert.equal(await ev(`document.querySelectorAll('#team-panel-artifacts .team-files-strip, #team-panel-artifacts .team-files-strip-host').length`), 0, 'no strip above the table');
        const moreItems = async () => {
            await ev(`document.querySelector('#team-panel-artifacts .list-bar-more-btn').click(); true`);
            await waitFor(`!!document.querySelector('#team-panel-artifacts .list-bar-more-menu:not([hidden]) [role=menuitem]')`, 'the More menu', 8000);
            return ev(`[...document.querySelectorAll('#team-panel-artifacts .list-bar-more-menu:not([hidden]) [role=menuitem]')].map(b => b.textContent.trim())`);
        };
        const clickItem = text => ev(`[...document.querySelectorAll('#team-panel-artifacts .list-bar-more-menu:not([hidden]) [role=menuitem]')].find(b => b.textContent.trim().startsWith(${JSON.stringify(text)})).click(); true`);
        await waitFor(`window.__copied !== undefined`, 'page hooks', 5000);
        let items = [];
        await waitFor(`(async () => { document.querySelector('#team-panel-artifacts .list-bar-more-btn').click(); await new Promise(r => setTimeout(r, 50)); const n = [...document.querySelectorAll('#team-panel-artifacts .list-bar-more-menu:not([hidden]) [role=menuitem]')].map(b => b.textContent.trim()); document.querySelector('#team-panel-artifacts .list-bar-more-btn').click(); return n.some(x => x.startsWith('Download the')); })()`, 'the folder actions arrive in More', 10000); // sleep-ok: reopens the menu until the team record has loaded
        items = await moreItems();
        assert.ok(items.includes('Copy folder path') && items.includes('Download the 3 files listed (zip)'), 'the zip item names what it holds (#17458): ' + JSON.stringify(items));
        await clickItem('Copy folder path');
        await waitFor(`window.__copied.length === 1`, 'the path is copied', 5000);
        assert.equal(await ev('window.__copied[0]'), `/Users/me/Coral/${B}`);
        await moreItems(); await clickItem('Download the');
        await waitFor(`window.__saved.length === 1`, 'the zip is saved', 10000);
        const saved = await ev('window.__saved[0]');
        assert.equal(saved.name, `${B}-files.zip`);
        const zip = path.join(os.tmpdir(), `${B}.zip`); fs.writeFileSync(zip, Buffer.from(saved.b64, 'base64'));
        const listing = JSON.parse(execFileSync('python3', ['-I', '-c', 'import json,sys,zipfile; z=zipfile.ZipFile(sys.argv[1]); assert z.testzip() is None; print(json.dumps({n: z.read(n).decode() for n in z.namelist()}))', zip]).toString());
        fs.rmSync(zip, { force: true });
        assert.deepEqual(Object.keys(listing).sort(), ['README.md', 'app.js', 'index.html'], 'the zip holds the three files');
        assert.equal(listing['index.html'], '<h1>Flashcards</h1><script src="app.js"></script>', 'whole and unchanged');

        // a phone: the search is behind More (Search and filters), the row is Sort, Group, More, Upload
        await Emulation.setDeviceMetricsOverride({ width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
        await ev(`window.openTeamPage(${JSON.stringify(B)}, { tab: 'artifacts' }); true`);
        await waitFor(`document.querySelectorAll('#team-panel-artifacts [data-artifact-id]').length === 3`, 'the files on a phone', 10000);
        const phone = await ev(`(() => { const r = document.querySelector('#team-panel-artifacts .list-bar-search-row'); const w = r.querySelector('.list-bar-search-wrap'); return { search: getComputedStyle(w).display, over: document.documentElement.scrollWidth > innerWidth, strip: !!document.querySelector('#team-panel-artifacts .team-files-strip') }; })()`);
        assert.ok(phone.search === 'none' && !phone.strip && !phone.over, 'phone: no search row, no strip, no sideways scroll: ' + JSON.stringify(phone));
        items = await moreItems();
        assert.equal(items[0], 'Search and filters', 'phone More starts with Search and filters: ' + JSON.stringify(items));
        await clickItem('Search and filters');
        await waitFor(`getComputedStyle(document.querySelector('#team-panel-artifacts .list-bar-search-wrap')).display !== 'none'`, 'the search opens', 5000);
        await Emulation.setDeviceMetricsOverride({ width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });

        console.log('PASS the Artifacts tab keeps the team folder actions in More');
    } finally {
        if (sid) await ev(`fetch('/api/sessions/live/${encodeURIComponent(sname || '')}/kill', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ agent_type: 'terminal', session_id: ${JSON.stringify(sid)} }) }).then(() => true)`).catch(() => {});
        await killSessions(ev, members);
        await removeBoards(ev, [B]).catch(() => {}); await client.close();
    }
})().catch(e => { console.error(e); process.exitCode = 1; });
