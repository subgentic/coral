// Open folder works for a remote computer through a Hub (#27150, the operator's report: 'self hosted coral doesn't allow opening folder on remote server in the more tab'): the computer's ⋯ menu offers it, and
// Browse and Open folder go to THAT computer (/api/remote/<id>/...); the New dialog's Open folder card asks which computer, since the Hub itself holds no folders. 1280 and 390. Drives Chrome over CDP through
// agent_view_harness.js against the isolated dev server; the Hub's computers and their answers are stubbed in the page.
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;
const { coralReady } = require('./helpers/wait');
const fs = require('node:fs');

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const failures = [];
    const check = (ok, what) => { if (!ok) failures.push(what); };
    const shot = async n => { const d = process.env.CORAL_SCREENSHOT_DIR; if (!d) return; fs.mkdirSync(d, { recursive: true }); fs.writeFileSync(`${d}/${n}.png`, Buffer.from((await Page.captureScreenshot({ format: 'png' })).data, 'base64')); };
    const S = `(window.__coralStatic || '/static/')`;
    const STUB = `(() => { const real = window.fetch.bind(window); const json = (b, s = 200) => Promise.resolve(new Response(JSON.stringify(b), { status: s, headers: { 'Content-Type': 'application/json' } }));
        window.__calls = []; localStorage.setItem('coral-group-computer', 'true'); // the computers' own rows, with their menus
        window.__pins = { 7: [{ path: '/srv/seven', name: 'seven', exists: true }], 8: [{ path: '/srv/eight', name: 'eight', exists: true }] };
        window.fetch = (u, o = {}) => { const url = new URL(String(u && u.url || u), location.href), m = (o.method || 'GET').toUpperCase(); const hit = /^\\/api\\/remote\\/(\\d+)(\\/api\\/.*)$/.exec(url.pathname);
            if (!hit) return real(u, o);
            const [, id, p] = hit;
            if (p === '/api/filesystem/list') { const at = url.searchParams.get('path') || '~'; window.__calls.push(m + ' ' + id + ' list ' + at); return json({ path: at, entries: at === '~' ? ['proj-' + id] : [] }); }
            if (p === '/api/pinned-folders') { if (m === 'POST') { const path = JSON.parse(o.body).path; window.__calls.push('POST ' + id + ' ' + path); const row = { path, name: path.split('/').pop(), exists: true }; (window.__pins[id] ||= []).push(row); return json(row); } return json({ folders: window.__pins[id] || [] }); }
            return json({}); }; return true; })()`;
    const shown = id => `(() => { const e = document.getElementById('${id}'); return !!e && getComputedStyle(e).display !== 'none' && e.getClientRects().length > 0; })()`;
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD }); await Page.addScriptToEvaluateOnNewDocument({ source: STUB });
        for (const [w, h, mobile] of [[1280, 820, false], [390, 844, true]]) {
            const at = `${w} px: `;
            await Emulation.setDeviceMetricsOverride({ width: w, height: h, deviceScaleFactor: 1, mobile }); await Emulation.setTouchEmulationEnabled({ enabled: mobile });
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev, 'startup', 'liveList', 'liveListLoaded', 'settings');
            const hub = () => ev(`(async () => { const { state } = await import(${S} + 'state.js'); state.hub = true; state.cloud = true; state.serversKnown = true; state.servers = [{ id: '7', label: 'Remote Mac', status: 'online', online: true }, { id: '8', label: 'Build box', status: 'online', online: true }];
                await (await import(${S} + 'pinned_folders.js')).loadPinnedFolders(); return true; })()`);
            await hub();
            if (mobile) await ev(`window.switchNavTab && window.switchNavTab('agents'); true`);
            await waitFor(`!![...document.querySelectorAll('[data-server-group="7"]')].find(e => e.getClientRects().length)`, at + 'the computer in the list', 8000);
            // 1. the computer's ⋯ menu offers Open folder, and it browses and opens on that computer
            const menu = await ev(`(() => { const row = [...document.querySelectorAll('[data-server-group="7"]')].find(e => e.getClientRects().length); row.querySelector('summary').click(); const b = row.querySelector('[data-server-launch="folder"]'); return { has: !!b, off: !!b && b.disabled }; })()`);
            check(menu.has && !menu.off, at + `the remote computer's menu offers Open folder: ${JSON.stringify(menu)}`);
            await shot(`open-folder-remote-menu-${w}`);
            if (menu.has) {
                await ev(`[...document.querySelectorAll('[data-server-group="7"] [data-server-launch="folder"]')].find(e => e.getClientRects().length).click(); true`);
                await waitFor(shown('open-folder-modal'), at + 'the Open folder dialog', 6000);
                await ev(`document.getElementById('open-folder-browse').click(); true`);
                await waitFor(`/proj-7/.test(document.getElementById('open-folder-browser-list').textContent)`, at + "Browse lists that computer's folders", 6000);
                await shot(`open-folder-remote-browse-${w}`);
                await ev(`(() => { const i = document.getElementById('open-folder-dir'); i.value = '~/proj-7'; document.getElementById('open-folder-submit').click(); return true; })()`);
                await waitFor(`window.__calls.includes('POST 7 ~/proj-7')`, at + 'the folder is opened on that computer', 6000);
                await waitFor(`!(${shown('open-folder-modal')})`, at + 'the dialog closes', 6000);
            }
            // 2. the New dialog's Open folder card (the sidebar's More button opens it): the Hub holds no folders, so the dialog asks which computer
            await ev(`window.showLaunchModal(); true`);
            await waitFor(shown('launch-type-open-folder'), at + 'the New dialog', 8000);
            await ev(`window.__calls.length = 0; document.getElementById('launch-type-open-folder').click(); true`);
            await waitFor(shown('open-folder-modal'), at + 'the Open folder dialog from New', 6000);
            const pick = await ev(`(() => { const s = document.getElementById('open-folder-server'); return { shown: !!s && s.getClientRects().length > 0, ids: s ? [...s.options].map(o => o.value) : [], value: s && s.value }; })()`);
            check(pick.shown && pick.ids.join() === '7,8' && pick.value === '7', at + `New > Open folder asks which computer: ${JSON.stringify(pick)}`);
            if (pick.shown) {
                await ev(`(() => { const s = document.getElementById('open-folder-server'); s.value = '8'; s.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`);
                await ev(`document.getElementById('open-folder-browse').click(); true`);
                await waitFor(`/proj-8/.test(document.getElementById('open-folder-browser-list').textContent)`, at + "Browse follows the chosen computer", 6000);
                await shot(`open-folder-remote-pick-${w}`);
                await ev(`(() => { document.getElementById('open-folder-dir').value = '~/proj-8'; document.getElementById('open-folder-submit').click(); return true; })()`);
                await waitFor(`window.__calls.includes('POST 8 ~/proj-8')`, at + 'the folder is opened on the chosen computer', 6000);
                const fits = await ev(`document.documentElement.scrollWidth <= innerWidth + 1`);
                check(fits, at + 'nothing is wider than the window');
            } else await ev(`document.querySelector('#open-folder-modal [data-on-click="m-hide-open-folder-modal"]').click(); true`);
        }
    } finally { await client.close(); }
    if (failures.length) { console.error(failures.join('\n')); process.exit(1); }
    console.log('open_folder_remote_browser: ok');
})().catch(e => { console.error(e); process.exit(1); });
