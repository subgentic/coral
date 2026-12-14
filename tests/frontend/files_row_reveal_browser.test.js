// Task #26423 (the Operator, screenshot of a Files row's Share menu): a file's Share menu on the Files tab and on the Browse tab has Open in Finder, under Share as artifact, as the preview's
// Share menu has (task #24297). It is offered only where the server names a file manager, which it does for a browser on its own computer alone (not the Hub, a phone or another computer);
// the item asks the server to show that file of the open agent's folder (POST reveal-file with the relative path and the session), the server resolving it within the agent's folder. Its row
// is 44 px on desktop and hidden on a phone with its icon; on Browse the keyboard reaches it from a file row with Tab (the row's buttons are Tab stops while it is the tree's), Enter opens it, arrows to the item and Enter chooses it.
// The answers are stubbed on the page (the server's reveal is never called). 1280 px and 390 px.
const assert = require('node:assert/strict');
const path = require('node:path');
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;
const { coralReady } = require('./helpers/wait');

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const { Input } = client;
    const MOD = `(window.__coralStatic || '/static/')`;
    const press = async (k, code, vk, modifiers = 0) => { const base = { key: k, code, windowsVirtualKeyCode: vk, modifiers }; await Input.dispatchKeyEvent({ type: 'keyDown', ...base, ...(k === 'Enter' ? { text: '\r' } : {}) }); await Input.dispatchKeyEvent({ type: 'keyUp', ...base }); };
    const stub = reveal => ev(`(() => { const R = window.fetch; window.__reveals = [];
        const json = (b, status = 200) => Promise.resolve(new Response(JSON.stringify(b), { status, headers: { 'content-type': 'application/json' } }));
        window.fetch = (u, o) => { const url = String(u && u.url || u), method = (o && o.method) || 'GET';
            if (/\\/api\\/sessions\\/live\\/[^/]+\\/files(\\?|$)/.test(url)) return json({ files: [{ filepath: 'out/report.html', status: '??', additions: 0, deletions: 0, recorded_at: '2026-10-28T09:00:00Z' }], diff_mode: 'branch_point', is_git: false });
            if (/\\/search-files\\?/.test(url) && /view=explorer/.test(url)) return json({ entries: [{ name: 'README.md', type: 'file', path: 'README.md' }], root: '/work/demo' });
            if (/\\/api\\/system\\/editors/.test(url)) return json({ editors: [], reveal: ${JSON.stringify(reveal)} });
            if (/\\/reveal-file$/.test(url) && method === 'POST') { window.__reveals.push({ url, body: JSON.parse(o.body) }); return json({ ok: true }); }
            return R(u, o); };
        return true; })()`);
    const SHARE = `#changed-files-list .file-item [data-on-click="file-share"]`;
    const items = () => ev(`[...document.querySelectorAll('#file-row-share-menu > *')].filter(e => !e.hidden).map(e => e.getAttribute('role') === 'separator' ? '---' : e.textContent.trim())`);
    const menuOpen = `(() => { const m = document.getElementById('file-row-share-menu'); return !!m && !m.hidden && m.querySelectorAll('[role="menuitem"]').length > 0; })()`;
    const close = () => press('Escape', 'Escape', 27);
    const agent = async (w, h, mobile, reveal) => {
        await Emulation.setDeviceMetricsOverride({ width: w, height: h, deviceScaleFactor: 1, mobile }); await Emulation.setTouchEmulationEnabled({ enabled: mobile });
        await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install();
        await coralReady(ev, 'startup', 'liveList', 'liveListLoaded', 'settings'); await stub(reveal);
        await ev(`window.__m.add('rf-bot', 'A', 4, { sleeping: false }); true`);
        await ev(`window.selectLiveSession('rf-bot', 'claude', 'rf-bot-id', 'local'); true`);
        await waitFor(`document.body.classList.contains('live-session-active') && !!document.getElementById('changed-files-title')`, `${w}: the agent's page`, 8000);
        if (mobile) await ev(`document.getElementById('popout-panel-toggle-btn')?.click(); true`).catch(() => {});
        await ev(`window.switchAgenticTab('files', 'top'); true`);
        await ev(`import(${MOD} + 'changed_files.js').then(m => m.loadChangedFiles('rf-bot', 'rf-bot-id')).then(() => true)`);
        await waitFor(`!!document.querySelector(${JSON.stringify(SHARE)})`, `${w}: the row's Share button`, 8000);
        if (mobile) await ev(`document.querySelector('#changed-files-list .file-more-btn').click(); true`); // a phone's row keeps its buttons behind More
    };
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        for (const [w, h, mobile] of [[1280, 800, false], [390, 844, true], [844, 390, true]]) {
            await agent(w, h, mobile, 'Show in Finder');
            // Exercise the actual preview Share module as well as both row surfaces.
            const preview = await ev(`(async()=>{
                const b=document.createElement('button'); b.textContent='Share'; b.setAttribute('aria-controls','preview-file-share-menu'); document.body.append(b);
                const {toggleShareMenu}=await import(${MOD}+'preview_file_share.js');
                await toggleShareMenu(b,{filepath:'out/report.html'});
                const menu=document.getElementById('preview-file-share-menu');
                const item=menu.querySelector('[data-share="reveal"]');
                const result={shown:!!item,height:item?.getBoundingClientRect().height||0};
                if(item)item.click();
                return result;
            })()`);
            assert.equal(preview.shown,!mobile,`${w}: preview file manager visibility`);
            if(!mobile){
                assert.ok(preview.height>=44,'preview Finder target is 44 px');
                await waitFor(`window.__reveals.length===1`,'preview requests a bounded reveal',5000);
                assert.deepEqual((await ev('window.__reveals[0]')).body,{filepath:'out/report.html',session_id:'rf-bot-id'});
            }
            await close(); await ev(`window.__reveals=[];true`);
            // Files: Share as artifact, Open in Finder, a line, Download
            await ev(`document.querySelector(${JSON.stringify(SHARE)}).click(); true`);
            await waitFor(menuOpen, `${w}: the Files row's Share menu`, 5000);
            if (mobile) {
                assert.deepEqual(await items(), ['Share as artifact', '---', 'Download'], 'phone hides the desktop file manager even if the server names Finder');
                await close();
                continue;
            }
            assert.deepEqual(await items(), ['Share as artifact', 'Open in Finder', '---', 'Download'], `${w}: Open in Finder is under Share as artifact`);
            const item = await ev(`(() => { const b = [...document.querySelectorAll('#file-row-share-menu [role="menuitem"]')].find(e => e.textContent.trim() === 'Open in Finder'); const r = b.getBoundingClientRect(); return { h: Math.round(r.height), icon: !!b.querySelector('svg'), tag: b.tagName }; })()`);
            assert.ok(item.h >= 44 && item.icon && item.tag === 'BUTTON', `${w}: a ${mobile ? 44 : 36} px button row with its icon: ${JSON.stringify(item)}`);
            if (!mobile && process.env.CORAL_SCREENSHOT_DIR) {
                const shot = await Page.captureScreenshot({ format: 'png' });
                require('node:fs').writeFileSync(path.join(process.env.CORAL_SCREENSHOT_DIR, 'files-row-open-in-finder-1280.png'), Buffer.from(shot.data, 'base64'));
            }
            await ev(`[...document.querySelectorAll('#file-row-share-menu [role="menuitem"]')].find(e => e.textContent.trim() === 'Open in Finder').click(); true`);
            await waitFor(`window.__reveals.length === 1`, `${w}: the file shown`, 5000);
            const asked = await ev(`window.__reveals[0]`);
            assert.match(asked.url, /\/api\/sessions\/live\/rf-bot\/reveal-file$/, `${w}: the open agent's reveal`);
            assert.deepEqual(asked.body, { filepath: 'out/report.html', session_id: 'rf-bot-id' }, `${w}: the row's path in the agent's folder, and the session`);

            // Browse: a file row's Share button opens the same menu; the keyboard reaches it from the row
            await ev(`window.switchAgenticTab('browse', 'top'); true`);
            await waitFor(`!!document.querySelector('#file-explorer-view .explorer-item[data-path="README.md"]')`, `${w}: the Browse row`, 8000);
            assert.equal(await ev(`(() => { const b = document.querySelector('#file-explorer-view .explorer-item[data-path="README.md"] .explorer-action-btn[aria-haspopup="menu"]'); return b && [b.getAttribute('aria-label'), b.title, b.getAttribute('aria-controls')].join('|'); })()`), 'Share README.md|Share|file-row-share-menu', `${w}: a Browse file row has a named Share menu button`);
            await ev(`document.querySelector('#file-explorer-view .explorer-item[data-path="README.md"]').focus(); true`);
            const onShare = `document.activeElement?.getAttribute('aria-label') === 'Share README.md'`;
            for (let i = 0; i < 4 && !(await ev(onShare)); i++) await press('Tab', 'Tab', 9);
            assert.ok(await ev(onShare), `${w}: Tab from the row reaches its Share button`);
            await press('Enter', 'Enter', 13);
            await waitFor(menuOpen, `${w}: Enter opens the row's Share menu`, 5000);
            assert.deepEqual(await items(), ['Share as artifact', 'Open in Finder', '---', 'Download'], `${w}: the Browse row's menu`);
            assert.equal(await ev(`document.activeElement.textContent.trim()`), 'Share as artifact', `${w}: the first item has the focus`);
            await press('ArrowDown', 'ArrowDown', 40);
            assert.equal(await ev(`document.activeElement.textContent.trim()`), 'Open in Finder', `${w}: the arrow reaches Open in Finder`);
            await press('Enter', 'Enter', 13);
            await waitFor(`window.__reveals.length === 2`, `${w}: Enter shows the Browse file`, 5000);
            assert.deepEqual((await ev(`window.__reveals[1]`)).body, { filepath: 'README.md', session_id: 'rf-bot-id' }, `${w}: the Browse row's path`);
            await waitFor(`document.getElementById('file-row-share-menu').hidden`, `${w}: a choice closes the menu`, 3000);
        }
        // where the server names no file manager (a phone or another computer reaching this one, or the Hub): no item, and nothing is shown
        await agent(1280, 800, false, '');
        await ev(`document.querySelector(${JSON.stringify(SHARE)}).click(); true`);
        await waitFor(menuOpen, 'the menu without a file manager', 5000);
        assert.deepEqual(await items(), ['Share as artifact', '---', 'Download'], 'no Open in Finder where the server names no file manager');
        await close();
        assert.equal(await ev(`window.__reveals.length`), 0, 'nothing was shown');
        console.log('PASS Open in Finder on the Files and Browse rows\' Share menus, by mouse and keyboard, at desktop; hidden at 390 and without a file manager');
    } finally { await client.close(); }
})().catch(e => { console.error(e); process.exit(1); });
