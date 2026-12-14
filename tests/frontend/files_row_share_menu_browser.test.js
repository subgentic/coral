// A Files row's Share menu (task #24429, the Operator: "make the download and link into the share icon that opens the list"): the row's buttons are Copy path, Preview, Edit and Share;
// Download and the link icon (Share as artifact) are no buttons of their own. Share opens Share as artifact, then under a line Download, in the preview's Share menu (task #24297): an icon
// and a name per 36 px row (44 px on a phone), the first item focused, Escape gives the focus back to Share, each item does its job. The menu is made on the first press. 1280 px and 390 px.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;
const { coralReady } = require('./helpers/wait');

const HEX = 'e'.repeat(64);

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const { Input } = client;
    const sleep = ms => new Promise(r => setTimeout(r, ms)); // sleep-ok: the agent's page draws over frames; there is no completion event
    const MOD = `(window.__coralStatic || '/static/')`;
    const stub = () => ev(`(() => { const R = window.fetch; window.__saved = []; window.__posts = []; window.__blobs = {}; const mk = URL.createObjectURL; URL.createObjectURL = b => { const u = mk.call(URL, b); window.__blobs[u] = b; return u; };
        const json = (b, status = 200) => Promise.resolve(new Response(JSON.stringify(b), { status, headers: { 'content-type': 'application/json' } }));
        window.fetch = (u, o) => { const url = String(u && u.url || u), method = (o && o.method) || 'GET';
            if (/\\/api\\/sessions\\/live\\/[^/]+\\/files(\\?|$)/.test(url)) return json({ files: [{ filepath: 'out/report.html', status: '??', additions: 0, deletions: 0, recorded_at: '2026-10-28T09:00:00Z' }], diff_mode: 'branch_point', is_git: false });
            if (/\\/file-content\\?/.test(url) && /download=1/.test(url)) return Promise.resolve(new Response('<h1>Report</h1>', { status: 200 }));
            if (/\\/file-content\\?/.test(url)) return json({ filepath: 'out/report.html', content: '<h1>Report</h1>', working_directory: '/w' });
            if (/\\/share-file\\?/.test(url) && method === 'POST') { window.__posts.push(url); return json({ uri: 'coral://artifacts/${HEX}' }); }
            if (/\\/api\\/system\\/editors/.test(url)) return json({ editors: [], reveal: '' }); // no file manager named: Open in Finder is files_row_reveal's (task #26423), this menu's pin is the same on every computer
            return R(u, o); };
        const click = HTMLAnchorElement.prototype.click;
        HTMLAnchorElement.prototype.click = function () { if (this.hasAttribute('download')) { window.__saved.push(this.download); return; } return click.call(this); };
        return true; })()`);
    const key = async k => { await Input.dispatchKeyEvent({ type: 'keyDown', key: k, code: k, windowsVirtualKeyCode: k === 'Escape' ? 27 : 0 }); await Input.dispatchKeyEvent({ type: 'keyUp', key: k, code: k, windowsVirtualKeyCode: k === 'Escape' ? 27 : 0 }); };
    const SHARE = `#changed-files-list .file-item [data-on-click="file-share"]`;
    const items = () => ev(`[...document.querySelectorAll('#file-row-share-menu > *')].filter(e => !e.hidden).map(e => e.getAttribute('role') === 'separator' ? '---' : e.textContent.trim())`);
    const open = async () => {
        await ev(`document.querySelector(${JSON.stringify(SHARE)}).click(); true`);
        await waitFor(`(() => { const m = document.getElementById('file-row-share-menu'); return !!m && !m.hidden && m.querySelectorAll('[role="menuitem"]').length > 0; })()`, 'the row\'s Share menu open with its items', 5000);
    };
    const choose = async label => { await open(); await ev(`[...document.querySelectorAll('#file-row-share-menu [role="menuitem"]')].find(e => e.textContent.trim() === ${JSON.stringify(label)}).click(); true`); };
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        for (const [w, h, mobile] of [[1280, 800, false], [390, 844, true]]) {
            await Emulation.setDeviceMetricsOverride({ width: w, height: h, deviceScaleFactor: 1, mobile }); await Emulation.setTouchEmulationEnabled({ enabled: mobile });
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install();
            await coralReady(ev, 'startup', 'liveList', 'liveListLoaded', 'settings'); await stub();
            await ev(`window.__m.add('rs-bot', 'A', 4, { sleeping: false }); true`); await sleep(800); // sleep-ok: the list redraws over frames
            await ev(`window.selectLiveSession('rs-bot', 'claude', 'rs-bot-id', 'local'); true`); await sleep(1200); // sleep-ok: the agent's page settles over frames
            if (mobile) await ev(`document.getElementById('popout-panel-toggle-btn')?.click(); true`).catch(() => {});
            await ev(`window.switchAgenticTab('files', 'top'); true`);
            await ev(`import(${MOD} + 'changed_files.js').then(m => m.loadChangedFiles('rs-bot', 'rs-bot-id')).then(() => true)`);
            await waitFor(`!!document.querySelector(${JSON.stringify(SHARE)})`, `${w}: the row's Share button`, 8000);
            if (mobile) await ev(`document.querySelector('#changed-files-list .file-more-btn').click(); true`); // a phone's row keeps its buttons behind More

            // the row: Copy path, Preview, Edit and Share; no Download and no link icon of their own
            const bar = await ev(`[...document.querySelectorAll('#changed-files-list .file-item .file-action-btns > button')].map(b => b.getAttribute('aria-label'))`);
            assert.deepEqual(bar, ['Copy path of report.html', 'Preview report.html', 'Edit report.html', 'Share report.html'], `${w}: the row is Copy, Preview, Edit and Share`);
            assert.equal(await ev(`!!document.querySelector('#changed-files-list [data-on-click="file-download"]')`), false, `${w}: Download is in the menu now`);
            assert.equal(await ev(`[...document.querySelectorAll('#changed-files-list .file-item .file-action-btns button')].some(b => /as an artifact/.test(b.getAttribute('aria-label')))`), false, `${w}: and so is the link icon`);
            assert.equal(await ev(`(() => { const b = document.querySelector(${JSON.stringify(SHARE)}); return [b.getAttribute('aria-haspopup'), b.getAttribute('aria-expanded'), b.title].join('|'); })()`), 'menu|false|Share', `${w}: Share is a menu button`);
            assert.equal(await ev(`!!document.getElementById('file-row-share-menu')`), false, `${w}: the menu is made on the first press, not at the start`);

            // the menu: Share as artifact, a line, Download; rows 36 px (44 px on a phone), the first item focused, an icon each, on screen
            await open();
            assert.deepEqual(await items(), ['Share as artifact', '---', 'Download'], `${w}: the menu's items in order`);
            assert.equal(await ev(`document.querySelector(${JSON.stringify(SHARE)}).getAttribute('aria-expanded')`), 'true', `${w}: Share says it is open`);
            assert.equal(await ev(`document.activeElement.textContent.trim()`), 'Share as artifact', `${w}: the first item has the focus`);
            const rows = await ev(`[...document.querySelectorAll('#file-row-share-menu [role="menuitem"]')].map(e => Math.round(e.getBoundingClientRect().height))`);
            assert.ok(rows.every(r => r >= (mobile ? 44 : 36)), `${w}: every row is ${mobile ? 44 : 36} px or more: ${rows}`);
            assert.ok(await ev(`(() => { const r = document.getElementById('file-row-share-menu').getBoundingClientRect(); return r.left >= 0 && r.right <= innerWidth && r.bottom <= innerHeight && r.top >= 0; })()`), `${w}: the menu is on screen`);
            assert.ok(await ev(`[...document.querySelectorAll('#file-row-share-menu [role="menuitem"]')].every(e => !!e.querySelector('svg'))`), `${w}: every item has its icon`);
            await key('ArrowDown');
            assert.equal(await ev(`document.activeElement.textContent.trim()`), 'Download', `${w}: the arrow moves to Download`);
            await key('Escape');
            await waitFor(`document.getElementById('file-row-share-menu').hidden && document.activeElement === document.querySelector(${JSON.stringify(SHARE)})`, 'the menu closed and the focus on Share', 3000);
            assert.equal(await ev(`window.__posts.length + window.__saved.length`), 0, `${w}: opening and closing the menu shared and saved nothing`);

            // each item does its job; the row did not open the file behind it
            await choose('Share as artifact');
            await waitFor(`window.__posts.length === 1`, 'the file shared', 5000);
            assert.match(await ev(`window.__posts[0]`), /share-file\?.*filepath=out%2Freport\.html/, `${w}: the file's path is sent`);
            await waitFor(`!!document.querySelector('.toast .toast-action')`, 'the toast with its link', 3000);
            assert.ok(await ev(`[...document.querySelectorAll('.toast')].some(t => /coral:\\/\\/artifacts\\/e{8}/.test(t.textContent) && /Copy link/.test(t.textContent))`), `${w}: the toast shows the link and Copy link`);
            await choose('Download');
            await waitFor(`window.__saved.includes('report.html')`, 'report.html saved', 5000);
            assert.equal(await ev(`!!document.querySelector('#preview-toolbar .preview-toolbar-path')`), false, `${w}: a choice does not open the file`);
        }
        console.log('PASS Files row Share menu: Copy, Preview, Edit and Share; Share as artifact and Download in its menu, each works, Escape gives focus back, made on the first press, at 1280 and 390');
    } finally { await client.close(); }
})().catch(e => { console.error(e); process.exit(1); });
