// #26328: deleting a board reserves its name until server restart.
const __boardRun = '-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
// Task #26175 (the Operator, phone 390, Needs you): a permission row that came with no waiting_since sat at the bottom of the list, under days-old files, with no time where every other row shows one.
// Coral Hub's session projection passes waiting_kind and waiting_summary but not waiting_since, so every agent wait seen through the Hub is such a row. The list dates it from when this browser first
// saw that request: newest first like every other row, its time in the same place. A file for review from 14 days ago and a permission row with no waiting_since: the permission row is above, with a time.
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;
const { coralReady, framesJs } = require('./helpers/wait');
const { removeBoards } = require('./helpers/board_cleanup');

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const failures = [];
    const check = require('./helpers/browser_check')(failures);
    const T = '#group-table-view .needs-ledger', S = `(window.__coralStatic || '/static/')`;
    const shot = require('./helpers/browser_shot')(Page);
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        await Emulation.setDeviceMetricsOverride({ width: 390, height: 844, deviceScaleFactor: 1, mobile: true }); await Emulation.setTouchEmulationEnabled({ enabled: true });
        await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev, 'startup', 'liveList', 'liveListLoaded', 'settings');
        await ev(`fetch('/api/board/pt${__boardRun}/subscribe', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ subscriber_id: 'Writer', job_title: 'W' }) }).then(r => r.status)`);
        await ev(`(() => { const original = window.fetch, json = b => Promise.resolve(new Response(JSON.stringify(b), { headers: { 'Content-Type': 'application/json' } })), hex = n => n.toString(16).padStart(64, '0');
            window.__items = [{ id: hex(1), name: 'status-update.md', media_type: 'text/markdown', size: 30, created_at: new Date(Date.now() - 14 * 86400000).toISOString(), source: 'upload', available: true, tags: ['for review'], uri: 'coral://artifacts/' + hex(1), uploaded_by: 'Writer', review_question: 'Anything to change?' }];
            window.fetch = (url, opts = {}) => { const pu = new URL(String(url), location.href), page = pu.pathname === '/api/team-artifacts' ? window.__reviewFixturePage(pu, location.href, { 'pt${__boardRun}': window.__items }) : null; if (page) return json(page); const u = window.__reviewFixtureURL(String(url), location.origin);
                if (u.pathname.startsWith('/api/artifacts/')) return Promise.resolve(new Response('Review preview text', { headers: { 'Content-Type': 'text/plain' } }));
                if (u.pathname !== '/api/board/pt${__boardRun}/artifacts') return original(url, opts);
                return json({ project: 'pt${__boardRun}', artifacts: window.__items, has_more: false }); }; return true; })()`);
        await ev(`window.switchNavTab('hub-inbox'); true`);
        await ev(`import(${S} + 'inbox_tab.js').then(m => m.selectInboxTab('needs')).then(() => true)`);
        await waitFor(`!!document.querySelector('${T} .nl-file')`, 'the file for review', 20000);
        // the row as Coral Hub relays it: no waiting_since key at all
        await ev(`(async () => { const { state } = await import(${S} + 'state.js'); state.liveSessions = [{ name: 'lead', session_id: '00000001-0000-4000-8000-000000000026', agent_type: 'claude', server: 'local', status: null, display_name: 'Lead Developer', board_project: 'pt${__boardRun}', waiting_for_input: true, waiting_kind: 'permission', waiting_summary: 'Wants to run: gh run view 49004280345 --json status' }]; (await import(${S} + 'inbox_tab.js')).updateInboxTab(); return true; })()`);
        await waitFor(`!!document.querySelector('${T} .nl-permission')`, 'the permission row', 15000); await ev(framesJs(8));
        await shot('needs-permission-time-390');
        const seen = await ev(`(() => { const rows = [...document.querySelectorAll('${T} .nl-row')].filter(r => r.classList.contains('nl-permission') || r.classList.contains('nl-file')), when = r => (r?.querySelector('.nl-when')?.textContent || '').trim();
            const perm = document.querySelector('${T} .nl-permission'), file = document.querySelector('${T} .nl-file');
            return { order: rows.map(r => r.classList.contains('nl-permission') ? 'permission' : 'file'), permTime: when(perm), fileTime: when(file), permTimeIn: perm?.querySelector('.nl-when')?.parentElement?.className || '', fileTimeIn: file?.querySelector('.nl-when')?.parentElement?.className || '' }; })()`);
        check(seen.order[0] === 'permission' && seen.order.includes('file'), 'the permission row, newer than a 14-day-old file, is above it: ' + JSON.stringify(seen));
        check(!!seen.permTime && !!seen.fileTime, 'the permission row shows a time, as the file row does: ' + JSON.stringify(seen));
        check(seen.permTimeIn === seen.fileTimeIn, 'its time is in the same place as the file row\'s: ' + JSON.stringify(seen));
        // the time is when the request was first seen, not each redraw's now: kept across a reload
        const first = await ev(`(async () => { const m = await import(${S} + 'wait_first_seen.js').catch(() => null); return m?.waitFirstSeen?.({ server: 'local', session_id: '00000001-0000-4000-8000-000000000026', waiting_kind: 'permission', waiting_summary: 'Wants to run: gh run view 49004280345 --json status' }); })()`);
        await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev, 'startup');
        const again = await ev(`(async () => { const m = await import(${S} + 'wait_first_seen.js').catch(() => null); return m?.waitFirstSeen?.({ server: 'local', session_id: '00000001-0000-4000-8000-000000000026', waiting_kind: 'permission', waiting_summary: 'Wants to run: gh run view 49004280345 --json status' }); })()`);
        check(!!first && first === again, 'the first-seen time is kept across a reload: ' + JSON.stringify([first, again]));
        if (failures.length) throw new Error(failures.join('\n'));
        console.log('PASS needs_permission_time');
    } catch (e) { console.error(e); process.exitCode = 1; } finally { await removeBoards(ev, ["pt" + __boardRun]).catch(() => {}); try { await client.close(); } catch (_) {} }
})();
