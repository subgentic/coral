// The file preview's Share menu (task #24297, the mock the Operator approved on task #24295): the toolbar is star, Preview, Edit, Copy text (task #27554) and Share (Download and the link icon
// moved into the menu). Share opens Share via Dropbox…, Open in Finder, Copy path, Copy artifact URL and Download, in that order, Download under a line; each does its job.
// Finder is desktop-only (#26423); a phone never offers or sends a file-manager reveal.
// Escape closes the menu and the focus goes back to Share. An agent on another computer has Share via Dropbox (a copy made here, task #27546) and no Finder item. 1280 px and 390 px (rows 36 px, 44 px on a phone). Stubbed routes.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;
const { coralReady } = require('./helpers/wait');

const HEX = 'd'.repeat(64);

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const { Input } = client;
    const MOD = `(window.__coralStatic || '/static/')`;
    const sleep = ms => new Promise(r => setTimeout(r, ms)); // sleep-ok: the agent's page draws over frames; there is no completion event
    const stub = () => ev(`(() => { const R = window.fetch; window.__saved = []; window.__posts = []; window.__copied = []; window.__blobs = {}; const mk = URL.createObjectURL; URL.createObjectURL = b => { const u = mk.call(URL, b); window.__blobs[u] = b; return u; };
        Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: t => { window.__copied.push(t); return Promise.resolve(); } } });
        const json = (b, status = 200) => Promise.resolve(new Response(JSON.stringify(b), { status, headers: { 'content-type': 'application/json' } }));
        window.fetch = (u, o) => { const url = String(u && u.url || u), method = (o && o.method) || 'GET';
            if (/\\/api\\/sessions\\/live\\/[^/]+\\/files(\\?|$)/.test(url)) return json({ files: [{ filepath: 'out/report.html', status: '??', additions: 0, deletions: 0, recorded_at: '2026-10-28T09:00:00Z' }], diff_mode: 'branch_point', is_git: false });
            if (/\\/file-content\\?/.test(url) && /download=1/.test(url)) return Promise.resolve(new Response('<h1>Report</h1>', { status: 200 }));
            if (/\\/file-content\\?/.test(url)) return json({ filepath: 'out/report.html', content: '<h1>Report</h1>', working_directory: '/w' });
            if (/\\/api\\/system\\/editors/.test(url)) return json({ editors: [], reveal: 'Show in Finder' });
            if (/\\/share-file\\?/.test(url) && method === 'POST') { window.__posts.push('share'); return json({ uri: 'coral://artifacts/${HEX}' }); }
            if (/\\/reveal-file$/.test(url) && method === 'POST') { window.__posts.push('reveal ' + o.body); return json({ ok: true }); }
            if (/\\/api\\/dropbox\\/share\\/${HEX}/.test(url)) { window.__posts.push('dropbox'); return json({ connected: false }); }
            return R(u, o); };
        const click = HTMLAnchorElement.prototype.click;
        HTMLAnchorElement.prototype.click = function () { if (this.hasAttribute('download')) { window.__saved.push(this.download); return; } return click.call(this); };
        return true; })()`);
    const items = () => ev(`[...document.querySelectorAll('#preview-file-share-menu > *')].filter(e => !e.hidden).map(e => e.getAttribute('role') === 'separator' ? '---' : e.textContent.trim())`);
    const open = async () => {
        await ev(`document.querySelector('#preview-toolbar [aria-haspopup="menu"]').click(); true`);
        await waitFor(`(() => { const m = document.getElementById('preview-file-share-menu'); return !!m && !m.hidden && m.querySelectorAll('[role="menuitem"]').length > 0; })()`, 'the Share menu open with its items', 5000);
    };
    const choose = async label => { await open(); await ev(`[...document.querySelectorAll('#preview-file-share-menu [role="menuitem"]')].find(e => e.textContent.trim() === ${JSON.stringify(label)}).click(); true`); };
    const key = async k => { await Input.dispatchKeyEvent({ type: 'keyDown', key: k, code: k, windowsVirtualKeyCode: k === 'Escape' ? 27 : 0 }); await Input.dispatchKeyEvent({ type: 'keyUp', key: k, code: k, windowsVirtualKeyCode: k === 'Escape' ? 27 : 0 }); };
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        for (const [w, h, mobile] of [[1280, 800, false], [390, 844, true]]) {
            await Emulation.setDeviceMetricsOverride({ width: w, height: h, deviceScaleFactor: 1, mobile }); await Emulation.setTouchEmulationEnabled({ enabled: mobile });
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install();
            await coralReady(ev); await stub();
            await ev(`window.__m.add('sh-bot', 'A', 4, { sleeping: false }); true`); await sleep(800); // sleep-ok: the list redraws over frames
            await ev(`window.selectLiveSession('sh-bot', 'claude', 'sh-bot-id', 'local'); true`); await sleep(1200); // sleep-ok: the agent's page settles over frames
            if (mobile) await ev(`document.getElementById('popout-panel-toggle-btn')?.click(); true`).catch(() => {});
            await ev(`window.switchAgenticTab('files', 'top'); window.openFilePreview('out/report.html'); true`);
            await waitFor(`!!document.querySelector('#preview-toolbar [aria-haspopup="menu"]') && !!document.querySelector('#preview-body h1, #preview-body iframe, #preview-body .cm-editor, #preview-body pre')`, 'the file open with a Share button', 8000);

            // the toolbar: star, Preview, Edit, Share; no Download or link icon of its own
            const bar = await ev(`[...document.querySelectorAll('#preview-toolbar .inline-preview-actions > button, #preview-toolbar .inline-preview-actions > span > button')].map(b => b.getAttribute('aria-label') || b.title)`);
            assert.deepEqual(bar, ['Star', 'Preview', 'Edit', 'Copy text', 'Share'], `${w}: the toolbar is star, Preview, Edit, Copy text (task #27554) and Share`);
            assert.equal(await ev(`!!document.querySelector('#preview-toolbar [data-action="download-file"], #preview-toolbar [data-action="share-file"]')`), false, `${w}: Download and the link icon are in the menu now`);

            // The approved order, with Finder only on desktop (#26423); Download under a line, rows 36 px (44 px on a phone), the first item focused
            await open();
            assert.deepEqual(await items(), ['Share via Dropbox…', ...(mobile ? [] : ['Open in Finder']), 'Copy path', 'Copy artifact URL', '---', 'Download'], `${w}: the menu's items in order`);
            assert.equal(await ev(`document.querySelector('#preview-toolbar [aria-haspopup="menu"]').getAttribute('aria-expanded')`), 'true', `${w}: Share says it is open`);
            assert.equal(await ev(`document.activeElement.textContent.trim()`), 'Share via Dropbox…', `${w}: the first item has the focus`);
            const rows = await ev(`[...document.querySelectorAll('#preview-file-share-menu [role="menuitem"]')].map(e => Math.round(e.getBoundingClientRect().height))`);
            assert.ok(rows.every(r => r >= (mobile ? 44 : 36)), `${w}: every row is ${mobile ? 44 : 36} px or more: ${rows}`);
            const fit = await ev(`(() => { const r = document.getElementById('preview-file-share-menu').getBoundingClientRect(); return r.left >= 0 && r.right <= innerWidth && r.bottom <= innerHeight; })()`);
            assert.ok(fit, `${w}: the menu is on screen`);
            assert.ok(await ev(`[...document.querySelectorAll('#preview-file-share-menu [role="menuitem"]')].every(e => !!e.querySelector('svg'))`), `${w}: every item has its icon`);
            await key('Escape');
            await waitFor(`document.getElementById('preview-file-share-menu').hidden && document.activeElement === document.querySelector('#preview-toolbar [aria-haspopup="menu"]')`, 'the menu closed and the focus on Share', 3000);

            // each item does its job
            await choose('Copy path');
            await waitFor(`window.__copied.includes('/w/out/report.html')`, 'the path copied', 3000);
            await choose('Copy artifact URL');
            await waitFor(`window.__copied.includes('coral://artifacts/${HEX}')`, 'the artifact URL copied', 5000);
            assert.ok(await ev(`[...document.querySelectorAll('.toast .toast-action, .toast button')].some(b => /Copy link/.test(b.textContent))`), `${w}: the toast keeps its Copy link`);
            await choose('Download');
            await waitFor(`window.__saved.includes('report.html')`, 'report.html saved', 5000);
            if (!mobile) {
                await choose('Open in Finder');
                await waitFor(`window.__posts.some(p => p.startsWith('reveal ') && p.includes('out/report.html'))`, 'the file shown in the file manager', 5000);
            }
            await choose('Share via Dropbox…');
            await waitFor(`window.__posts.includes('dropbox') && !!document.querySelector('dialog[open]')`, 'the Dropbox dialog', 5000);
            assert.ok(/Connect Dropbox/.test(await ev(`document.querySelector('dialog[open]').textContent`)), `${w}: not connected, the dialog says how to connect`);
            await key('Escape');
            await waitFor(`!document.querySelector('dialog[open]')`, 'the dialog closed', 3000);

            if (mobile) {
                assert.equal(await ev(`!!document.querySelector('#preview-file-share-menu [data-share="reveal"]')`), false, '390: no Finder item on a phone');
                assert.equal(await ev(`window.__posts.some(p => p.startsWith('reveal '))`), false, '390: phone actions never send a file-manager reveal');
            }

            // an agent on another computer: Share via Dropbox shares a copy made here (task #27546); no Finder item
            await ev(`(async () => { const st = (await import(${MOD} + 'state.js')).state; st.currentSession.server = 'http://10.9.9.9:8420'; return true; })()`);
            await open();
            const far = await items();
            assert.match(far[0], /^Share via Dropbox….*does not need Dropbox$/, `${w}: another computer's file is shared via this computer's Dropbox (task #27546)`);
            assert.deepEqual(far.slice(1), ['Copy path', 'Copy artifact URL', '---', 'Download'], `${w}: another computer's file has no Finder item`);
            await key('Escape');
        }
        console.log('PASS preview Share menu: star, Preview, Edit, Share; Dropbox, desktop-only Finder, Copy path, Copy artifact URL, Download in order, each works, Escape gives focus back, at 1280 and 390');
    } finally { await client.close(); }
})().catch(e => { console.error(e); process.exit(1); });
