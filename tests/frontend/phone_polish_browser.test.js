// Phone polish from the v2.0.21 walk (#11694, #11693), at 390: Inbox has no strip or scroll chevron; a toast stays below its folder title and above the bottom bar, covering no top row. The route stubbed in the page. Drives Chrome over CDP through agent_view_harness.js.
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;
const { coralReady } = require('./helpers/wait');
const { guardSettings } = require('./helpers/settings_guard');

const WORLD = `(() => {
    const real = window.fetch; const at = m => new Date(Date.now() - m * 60000).toISOString();
    const A = Array.from({ length: 13 }, (_, i) => ({ id: String(i + 1).padStart(64, '0'), name: 'report-' + (i + 1) + '.md', media_type: 'text/markdown', size: 1000 * (i + 1), created_at: at(5 + i * 5), available: true, inline: false, reference_count: 1, board_id: 'alpha', team: 'alpha', tags: ['for review'] }));
    const json = (b, status = 200) => Promise.resolve(new Response(JSON.stringify(b), { status, headers: { 'content-type': 'application/json' } }));
    window.fetch = (u, o = {}) => { const url = new URL(String(u), location.origin), p = url.pathname, m = (o.method || 'GET').toUpperCase();
        if (p === '/api/team-artifacts' && m === 'GET') return json({ artifacts: A, limit: 13, offset: 0, has_more: true, truncated: false, total: 34, all: 60, tag_counts: { 'for review': 31 }, teams: [{ board_id: 'alpha', team: 'alpha', all: 60 }] }); // the server's total for the filter (34) is not the pill's count (31)
        if (p === '/api/system/artifact-store/kept') return json({ kept: [] });
        return real(u, o); };
    return true; })()`;

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const failures = [];
    const guard = await guardSettings(); // the suite acknowledges the launch notice on the server (launch_disclosure_ack): put back at the end (#17688)
    const check = (ok, what) => { if (!ok) failures.push(what); };
    const S = `(window.__coralStatic || '/static/')`;
    const shot = async n => { const d = process.env.CORAL_SCREENSHOT_DIR; if (!d) return; require('node:fs').mkdirSync(d, { recursive: true }); require('node:fs').writeFileSync(`${d}/${n}.png`, Buffer.from((await Page.captureScreenshot({ format: 'png' })).data, 'base64')); };
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
            await Emulation.setDeviceMetricsOverride({ width: 390, height: 844, deviceScaleFactor: 1, mobile: true }); await Emulation.setTouchEmulationEnabled({ enabled: true });
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev, 'startup', 'liveList', 'liveListLoaded', 'settings');
            await ev(`localStorage.removeItem('coral.inbox.tab'); localStorage.removeItem('coral-team-artifacts-filters:@inbox'); ${WORLD}`);
            await ev(`window.switchNavTab('hub-inbox'); true`);
            await ev(`import(${S} + 'inbox_sidebar.js').then(m => m.openInboxGroup('artifacts')).then(() => true)`);
            await waitFor(`document.querySelectorAll('#group-table-view .ia-table .ir-row[data-key]').length >= 13`, 'the rows', 10000);
            check(await ev(`![...document.querySelectorAll('#group-table-view .view-list-nav, #group-table-view .view-list-edge-tap')].some(e => e.getClientRects().length)`), '390: no Inbox strip or scroll arrow');
            // (2) a toast starts below the tab strip
            await ev(`import(${S} + 'notifications.js').then(m => { m.showToast('Approved report-1.md.'); return true; })`);
            await waitFor(`!!document.querySelector('#toast-host .toast')`, 'the toast', 4000);
            await ev(`new Promise(r => setTimeout(r, 300))`); // sleep-ok: the column places itself after the toast is drawn
            await shot('phone-polish-390');
            const over = await ev(`(() => { const nav = document.querySelector('#group-table-title'), t = document.getElementById('notices'); if (!nav || !t) return null; return { navBottom: Math.round(nav.getBoundingClientRect().bottom), toastTop: Math.round(t.getBoundingClientRect().top) }; })()`);
            check(!!over && over.toastTop >= over.navBottom, 'the toast is below the tab strip: ' + JSON.stringify(over));
            // Approved three-line cards: no overlap with the first three rows or the source row (Orchestrator12:13Z); keep source interaction and bottom-nav clearance.
            await ev(`(async () => { const d = await (await fetch('/api/launch-disclosure')).json(); if (d && d.seen === false) { await fetch('/api/launch-disclosure/ack', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: d.id }) }); await import(${S} + 'launch_disclosure.js').then(m => m.refreshLaunchDisclosure()); } return true; })()`); // the launch notice (#16460) sits above the list in the phone Inbox and moves row 4 under the toast: this check is about the toast, so the notice is read first (isolated server)
            const low = await ev(`(() => { const t = document.getElementById('notices').getBoundingClientRect(), nav = document.getElementById('phone-nav'), n = nav && nav.getClientRects().length ? nav.getBoundingClientRect() : null, rows = [...document.querySelectorAll('#group-table-view .ia-table .ir-row[data-key]')].slice(0, 3).map(r => r.getBoundingClientRect()), source=[...document.querySelectorAll('.ia-table .ir-name')].find(n=>n.textContent==='report-1.md'), sr=source?.closest('.ir-row').getBoundingClientRect(), b=source?.getBoundingClientRect(), hit=b&&document.elementFromPoint(b.left+b.width/2,b.top+b.height/2); return { top: Math.round(t.top), bottom: Math.round(t.bottom), navTop: n ? Math.round(n.top) : null, vh: innerHeight, overRows: rows.filter(r => r.height > 0 && t.top < r.bottom && t.bottom > r.top).length,sourceOverlap:!!sr&&t.top<sr.bottom&&t.bottom>sr.top,sourceTouchable:!!source&&hit?.closest('.ir-row')===source.closest('.ir-row') }; })()`);
            check(low.overRows === 0 && !low.sourceOverlap && low.sourceTouchable && low.top > low.vh / 2 && (low.navTop === null || low.bottom <= low.navTop + 1), 'the toast is at the bottom, above the bottom bar, over none of the first three cards or its source row, whose action remains reachable: ' + JSON.stringify(low));
    } finally { await guard.restore(); await client.close(); }
    if (failures.length) { console.error(failures.join('\n')); process.exit(1); }
    console.log('phone_polish_browser: ok');
})().catch(e => { console.error(e); process.exit(1); });
