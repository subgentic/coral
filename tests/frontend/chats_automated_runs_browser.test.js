// Task #26579: the chat lists leave out the chats of automated runs (scheduled jobs, API runs, workflow steps) by default and say how many: the Filters panel has one "Show automated runs" control with
// "(N hidden)" in its label; turning it on reads the lists and the folder counts again with show_automated=1, is kept in the browser, and holds in every chat folder. At 1280 and 390. GET
// /api/sessions/history and its counts are stood in (the requests are recorded). Drives Chrome over CDP against the isolated dev server.
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;
const { FOLDER_ROWS } = require('./helpers/folder_rows');

const ROW = { session_id: 'sess-1', source_type: 'claude', agent_name: 'Frontend Dev', display_name: 'Frontend Dev', summary: 'Working on the importer', last_timestamp: '2026-10-25T10:00:00Z', duration_sec: 600, starred: true, archived: false, active: false, tags: [], type: 'agent' };
const COUNTS = { all: 1, group: 0, notes: 0, starred: 1, active: 0, archived: 0, by_agent_type: { claude: 1 }, tags: [] };

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const { settle, coralReady } = require('./helpers/wait').bind(ev);
    const results = [];
    const check = (label, cond, detail) => { results.push(!!cond); console.log(`[${cond ? 'PASS' : 'FAIL'}] ${label}${detail !== undefined ? ' - ' + detail : ''}`); };
    const lastRead = () => ev(`(window.__hist || []).slice(-1)[0] || null`);
    const lastCounts = () => ev(`(window.__cnt || []).slice(-1)[0] || null`);
    const controlLabel = () => ev(`(document.getElementById('inbox-chats-automated')?.parentElement?.textContent || '').trim()`);
    const checked = () => ev(`!!document.getElementById('inbox-chats-automated')?.checked`);
    const openFolder = async (key, mobile) => {
        if (mobile) await ev(`(() => { const s = document.querySelector('.view-list select'); s.value = ${JSON.stringify(key)}; s.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`);
        else await ev(`document.querySelector('.view-list-item[data-key="${key}"]').click(); true`);
        await waitFor(`!!document.querySelector('.inbox-folder-toolbar')`, 'the folder toolbar', 10000); await settle(300);
    };
    const panel = async () => { if (!(await ev(`document.querySelector('.inbox-folder-toolbar .list-bar-toggle').getAttribute('aria-expanded')`) === 'true')) { await ev(`document.querySelector('.inbox-folder-toolbar .list-bar-toggle').click(); true`); await settle(200); } };
    const stub = () => ev(`(() => { const R = window.fetch; window.__hist = []; window.__cnt = [];
        window.fetch = (u, o) => { const url = new URL(String(u), location.href), json = b => Promise.resolve(new Response(JSON.stringify(b), { status: 200, headers: { 'Content-Type': 'application/json' } })), shown = url.searchParams.get('show_automated') === '1';
            if (url.pathname === '/api/sessions/history/counts') { window.__cnt.push(Object.fromEntries(url.searchParams)); return json({ ...${JSON.stringify(COUNTS)}, automated: shown ? 0 : 3 }); }
            if (url.pathname === '/api/sessions/history') { window.__hist.push(Object.fromEntries(url.searchParams)); return json({ sessions: [${JSON.stringify(ROW)}], total: 1, page: 1, page_size: 50, ...(shown ? {} : { automated_hidden: 3 }) }); }
            return R(u, o); }; return true; })()`);
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        for (const [label, w, h, mobile] of [['1280', 1280, 800, false], ['390', 390, 844, true]]) {
            await Emulation.setDeviceMetricsOverride({ width: w, height: h, deviceScaleFactor: 1, mobile }); await Emulation.setTouchEmulationEnabled({ enabled: mobile });
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install();
            await coralReady('startup', 'liveList', 'settings');
            await ev(`try { for (const k of Object.keys(localStorage)) if (k.startsWith('coral-inbox-chats')) localStorage.removeItem(k); } catch {} true`);
            await stub();
            await ev(`window.switchNavTab('hub-inbox'); true`);
            await waitFor(`document.querySelectorAll('.view-list-item').length > 3 || !!document.querySelector('.view-list select')`, 'the folders', 10000);
            await openFolder('chats', mobile);
            await waitFor(`(window.__hist || []).length > 0 && (window.__cnt || []).length > 0`, 'the first reads', 8000);
            check(`${label}: by default the list is read without show_automated`, (await lastRead()).show_automated === undefined, JSON.stringify(await lastRead()));
            check(`${label}: and so are the folder counts`, (await lastCounts()).show_automated === undefined, JSON.stringify(await lastCounts()));
            await panel();
            await waitFor(`/3 hidden/.test(document.getElementById('inbox-chats-automated')?.parentElement?.textContent || '')`, 'the count in the control', 6000);
            check(`${label}: the control says how many are hidden`, (await controlLabel()) === 'Show automated runs (3 hidden)', await controlLabel());
            check(`${label}: and is off`, (await checked()) === false);

            await ev(`document.getElementById('inbox-chats-automated').click(); true`);
            await waitFor(`(window.__hist || []).some(p => p.show_automated === '1') && (window.__cnt || []).some(p => p.show_automated === '1')`, 'the reads with the runs shown', 8000);
            check(`${label}: turning it on reads the list with show_automated=1`, (await lastRead()).show_automated === '1', JSON.stringify(await lastRead()));
            check(`${label}: and the folder counts with it`, (await lastCounts()).show_automated === '1', JSON.stringify(await lastCounts()));
            check(`${label}: it is kept in the browser`, (await ev(`localStorage.getItem('coral-inbox-chats-show-automated')`)) === '1');
            await panel(); await waitFor(`document.getElementById('inbox-chats-automated')?.checked === true`, 'the control on', 4000);
            check(`${label}: the label has no count once they are shown`, (await controlLabel()) === 'Show automated runs', await controlLabel());
            check(`${label}: it is no chip and no filter in the icon`, (await ev(`document.querySelectorAll('.inbox-folder-toolbar .list-bar-chip').length`)) === 0 && !/on\\b/.test(await ev(`document.querySelector('.inbox-folder-toolbar .list-bar-toggle').getAttribute('aria-label')`)));

            await openFolder('chats-starred', mobile); await panel();
            check(`${label}: another folder has it on too`, (await checked()) === true);
            check(`${label}: and reads with it`, (await lastRead()).show_automated === '1' && (await lastRead()).starred === '1', JSON.stringify(await lastRead()));

            // remembered across a page load
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install();
            await coralReady('startup', 'liveList', 'settings'); await stub();
            await ev(`window.switchNavTab('hub-inbox'); true`);
            await waitFor(`document.querySelectorAll('.view-list-item').length > 3 || !!document.querySelector('.view-list select')`, 'the folders', 10000);
            await openFolder('chats', mobile); await panel();
            await waitFor(`(window.__hist || []).length > 0`, 'a read after the reload', 8000);
            check(`${label}: after a reload it is still on and the list is read with it`, (await checked()) === true && (await lastRead()).show_automated === '1', JSON.stringify(await lastRead()));

            await ev(`document.getElementById('inbox-chats-automated').click(); true`);
            await waitFor(`(window.__hist || []).slice(-1)[0] && (window.__hist || []).slice(-1)[0].show_automated === undefined`, 'the read with them hidden again', 8000);
            check(`${label}: turning it off hides them again and forgets the choice`, (await ev(`localStorage.getItem('coral-inbox-chats-show-automated')`)) === null);
            check(`${label}: nothing is wider than the screen`, (await ev(`document.documentElement.scrollWidth <= window.innerWidth + 1`)) === true);
        }
    } finally { await client.close(); }
    if (results.some(r => !r)) { console.error(`${results.filter(r => !r).length} of ${results.length} failed`); process.exit(1); }
    console.log(`\nAll ${results.length} automated-runs checks passed`);
})().catch(e => { console.error(e); process.exit(1); });
