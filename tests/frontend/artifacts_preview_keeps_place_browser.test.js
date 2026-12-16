// Task #27070 (Beta Tester 1's desktop jump walk 2, task #27061): Inbox > Artifacts, a file opened from the middle of the list stays where it was on screen. On open the table narrows
// beside the pane (its rows turn into tall cards) and the opened row went from y 347 to y 776; with uploads arriving while the preview is open, closing it with Esc or X moved the row
// 303 to 449 px and off the screen. At 1280 and 390; the list is stubbed in the page and the uploads come in as the artifacts feed tells of them.
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;
const { coralReady, framesJs } = require('./helpers/wait');

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const failures = [], S = `(window.__coralStatic || '/static/')`, L = '.inbox-artifacts-list', P = `document.querySelector('.inbox-detail-pane:not([hidden])')`;
    const row = `(document.querySelector('${L} [data-artifact-id="' + window.__ap.pick + '"]')?.closest('tr, .ir-row'))`;
    const at = () => ev(`(() => { const r = ${row}; return r && r.getClientRects().length ? Math.round(r.getBoundingClientRect().top) : null; })()`);
    let checked = 0;
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        for (const [w, h, mobile] of [[1280, 800, false], [390, 844, true]]) {
            for (const how of ['esc', 'x']) {
                await Emulation.setDeviceMetricsOverride({ width: w, height: h, deviceScaleFactor: 1, mobile }); await Emulation.setTouchEmulationEnabled({ enabled: mobile });
                await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev, 'startup', 'liveList', 'liveListLoaded', 'settings');
                await ev(`(() => { const original = window.fetch, team = 'place-team', hex = n => n.toString(16).padStart(64, '0'), json = b => new Response(JSON.stringify(b), { headers: { 'Content-Type': 'application/json' } }), now = Date.now();
                    const file = (n, i) => ({ team, id: hex(n), name: 'Report ' + n + '.md', media_type: 'text/markdown', size: 30, created_at: new Date(now - i * 5 * 60000).toISOString(), source: 'upload', available: true, tags: [], uri: 'coral://artifacts/' + hex(n), produced_by: 'Writer', session_id: 's1' });
                    window.__ap = { files: Array.from({ length: 60 }, (_, i) => file(i + 1, i + 1)), next: 1000, rev: 1, pick: hex(30), file };
                    window.fetch = async (url, o = {}) => { const u = new URL(String(url?.url || url), location.href), p = u.pathname;
                        if (p === '/api/team-artifacts') return json(window.__reviewFixturePage(u, location.href, { [team]: window.__ap.files }));
                        if (/^\\/api\\/artifacts\\/[0-9a-f]{64}$/.test(p)) return new Response('# Report\\n\\nWords.', { headers: { 'Content-Type': 'text/markdown' } });
                        if (p.startsWith('/api/board/' + team + '/artifacts')) return json({ project: team, artifacts: [], has_more: false });
                        return original(url, o); };
                    T.state.settings = { ...T.state.settings, inbox_welcome: 'off' }; window.switchNavTab('hub-inbox'); return true; })()`);
                await ev(`import(${S} + 'artifacts_feed.js').then(m => m.publishArtifactsRev({ 'place-team': 1 })).then(() => import(${S} + 'inbox_tab.js')).then(m => m.selectInboxTab('artifacts')).then(() => true)`);
                await waitFor(`!!${row} && document.querySelectorAll('${L} [data-artifact-id]').length >= 50`, 'the files', 15000).catch(async e => { console.error('diagnostics', await ev(`({ group: document.querySelector('#group-table-view')?.dataset.group, ids: [...document.querySelectorAll('[data-artifact-id]')].slice(0, 3).map(r => r.dataset.artifactId), rows: document.querySelectorAll('${L} tr, ${L} .ir-row').length, text: document.querySelector('#group-table-view')?.textContent.slice(0, 400) })`)); throw e; });
                await ev(`document.fonts.ready.then(() => true)`); await ev(framesJs(8));
                const before = await ev(`(() => { const r = ${row}; r.scrollIntoView({ block: 'center', behavior: 'instant' }); const sc = document.getElementById('group-table-view'), p = document.scrollingElement; return { y: Math.round(r.getBoundingClientRect().top), scroll: Math.max(sc.scrollTop, p.scrollTop) }; })()`);
                if (before.scroll < 300) failures.push(`${w} ${how}: the file is not well down the list (${JSON.stringify(before)})`);
                await ev(`document.querySelector('${L} [data-artifact-id="' + window.__ap.pick + '"]').click(); true`);
                await waitFor(`!!${P} && !!${P}.querySelector('.detail-doc')`, 'the preview', 10000); await ev(framesJs(20));
                const open = await at();
                // the SHOULD: on open the table narrows beside the pane at 1280; at 390 the pane is a sheet over the list and the row stays under it
                if (open == null || Math.abs(open - before.y) > 1) failures.push(`${w} ${how}: the opened row moved ${open == null ? '(gone)' : open - before.y} px on open (${before.y} -> ${open})`);
                // uploads arrive while the preview is open: newest first, so above the opened row, and the feed tells the list
                for (let k = 0; k < 3; k++) {
                    await ev(`(() => { const a = window.__ap; for (let i = 0; i < 3; i++) a.files.unshift(a.file(a.next++, 0)); return import(${S} + 'artifacts_feed.js').then(m => m.publishArtifactsRev({ 'place-team': ++a.rev })).then(() => true); })()`);
                    await waitFor(`!!document.querySelector('${L} [data-artifact-id="' + (window.__ap.next - 1).toString(16).padStart(64, '0') + '"]')`, 'the uploads drawn', 8000); await ev(framesJs(4));
                }
                if (how === 'esc') { await ev(`${P}.querySelector('.detail-close, .detail-back')?.focus(); true`); await client.Input.dispatchKeyEvent({ type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 }); await client.Input.dispatchKeyEvent({ type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 }); }
                else await ev(`[...${P}.querySelectorAll('.detail-close, .detail-back')].find(b => b.getClientRects().length).click(); true`);
                await waitFor(`!${P}`, 'the preview closed', 8000); await ev(framesJs(20));
                const after = await at();
                console.log(`${w} ${how}: row y ${before.y} -> open ${open} -> closed ${after}`);
                if (after == null || Math.abs(after - before.y) > 1) failures.push(`${w} ${how}: the opened row moved ${after == null ? '(gone)' : after - before.y} px on close (${before.y} -> ${after})`);
                checked++;
            }
        }
        if (checked !== 4) failures.push(`only ${checked} of 4 cases ran`);
        if (failures.length) { console.error('FAIL\n' + failures.join('\n')); process.exitCode = 1; } else console.log('PASS artifacts_preview_keeps_place');
    } finally { await client.close(); }
})().catch(e => { console.error(e); process.exit(1); });
