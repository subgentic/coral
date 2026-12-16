// Task #27114 (UI Accessibility's SHOULD on task #27053): Needs you holds the first row in view when the review window closes. If that row itself is answered or withdrawn while the
// window is open there is no copy of it to follow: the next recorded row that is still shown is held instead, so the reviewed row does not take the long jump back.
// At 1280 and 390, closed with the close button and with Back; more than a screen of questions comes in above while the window is open, as in review_close_keeps_place.
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;
const { coralReady, framesJs } = require('./helpers/wait');

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const failures = [], T = '#group-table-view', S = `(window.__coralStatic || '/static/')`, V = `document.querySelector('#artifact-viewer:not([hidden])')`;
    const NAME = 'Reading draft 5.md', fileRow = `[...document.querySelectorAll('${T} .nl-row.nl-file')].find(r => r.textContent.includes(${JSON.stringify(NAME)}))`;
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        await Page.addScriptToEvaluateOnNewDocument({ source: "localStorage.setItem('coral-inbox-group-mode','none');localStorage.setItem('coral-inbox-group-review-goal','false');" });
        for (const [w, h, mobile] of [[1280, 800, false], [390, 844, true]]) {
            for (const how of ['close', 'back']) {
                await Emulation.setDeviceMetricsOverride({ width: w, height: h, deviceScaleFactor: 1, mobile }); await Emulation.setTouchEmulationEnabled({ enabled: mobile });
                await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev, 'startup', 'liveList', 'liveListLoaded', 'settings');
                await ev(`(() => { const original = window.fetch, team = 'place-team', hex = n => n.toString(16).padStart(64, '0'), json = b => new Response(JSON.stringify(b), { headers: { 'Content-Type': 'application/json' } }), now = Date.now();
                    const st = window.__rc = { asks: Array.from({ length: 40 }, (_, i) => ({ kind: 'ask', board: team, board_label: team, id: i + 1, asker: 'Writer', text: 'Question ' + (i + 1) + ' about the release schedule', at: new Date(now - (i * 2 + 1) * 60000).toISOString() })),
                        files: Array.from({ length: 10 }, (_, i) => ({ team, id: hex(i + 1), name: 'Reading draft ' + i + '.md', media_type: 'text/markdown', size: 30, created_at: new Date(now - i * 8 * 60000).toISOString(), source: 'upload', available: true, tags: ['for review'], uri: 'coral://artifacts/' + hex(i + 1), produced_by: 'Writer', session_id: 's1' })), next: 100 };
                    window.fetch = async (url, o = {}) => { const u = new URL(String(url?.url || url), location.href), p = u.pathname;
                        if (p.endsWith('/review-drafts')) return json({ drafts_supported: false, drafts: [], count: 0, revision: 0, can_write: false, can_send: false });
                        if (p === '/api/team-artifacts') return json(window.__reviewFixturePage(u, location.href, { [team]: st.files }));
                        if (p === '/api/operator-asks') return json(JSON.parse(JSON.stringify(st.asks)));
                        if (/^\\/api\\/artifacts\\/[0-9a-f]{64}$/.test(p)) return new Response('# Plan\\n\\nWords.', { headers: { 'Content-Type': 'text/markdown' } });
                        if (p.startsWith('/api/board/' + team + '/artifacts')) return json({ project: team, artifacts: [], has_more: false });
                        return original(url, o); };
                    T.state.settings = { ...T.state.settings, inbox_welcome: 'off' }; localStorage.removeItem('coral-inbox-needs-filters'); window.switchNavTab('hub-inbox'); return true; })()`);
                await ev(`import(${S} + 'inbox_tab.js').then(m => m.selectInboxTab('needs')).then(() => Promise.all([import(${S} + 'inbox_reviews.js').then(m => m.refreshReviews(true)), import(${S} + 'operator_asks.js').then(m => m.refreshOperatorAsks(true))])).then(() => true)`);
                await waitFor(`document.querySelectorAll('${T} .nl-question').length >= 40 && !!(${fileRow})`, 'the questions and the file', 15000);
                await ev(`document.querySelectorAll('${T} .nl-group-toggle[aria-expanded="false"]').forEach(b => b.click()); document.fonts.ready.then(() => true)`); await ev(framesJs(8));
                const before = await ev(`(() => { const r = ${fileRow}; r.scrollIntoView({ block: 'center', behavior: 'instant' }); const sc = document.getElementById('group-table-view'), p = document.scrollingElement; return { y: Math.round(r.getBoundingClientRect().top), scroll: Math.max(sc.scrollTop, p.scrollTop), rows: document.querySelectorAll('${T} .nl-row').length }; })()`);
                // the first row in view, the one the place keeper anchors on when the window closes: it leaves while the window is open
                const first = await ev(`(() => { const sc = document.getElementById('group-table-view'), p = document.scrollingElement, top = sc.scrollTop > 0 ? sc.getBoundingClientRect().top : 0;
                    const r = [...document.querySelectorAll('${T} .ir-row[data-row-key], ${T} tr[data-key]')].filter(x => x.getClientRects().length).find(x => x.getBoundingClientRect().top >= top - 0.5);
                    const t = r?.textContent || ''; return { key: r?.dataset.rowKey ?? r?.dataset.key ?? null, ask: +(/Question (\\d+) about/.exec(t)?.[1] || 0), file: /Reading draft (\\d+)\\.md/.exec(t)?.[1] ?? null }; })()`);
                if (!first.ask && first.file == null) failures.push(`${w} ${how}: no question or file is first in view (${JSON.stringify(first)})`);
                if (first.file === '5') failures.push(`${w} ${how}: the reviewed file itself is first in view`);
                if (before.scroll < 300) failures.push(`${w} ${how}: the reviewed row is not well down the list (${JSON.stringify(before)})`);
                await ev(`(${fileRow}).querySelector('.nl-file-open, .nl-review-inline').click(); true`);
                await waitFor(`!!${V}`, 'the review window', 10000); await ev(framesJs(10));
                // while the window is open the first row in view is answered or withdrawn (a question) or its review ends (a file), and agents post twelve new questions, newest
                // first, so above the reviewed row and more than a screen of them at both widths
                await ev(`(() => { const st = window.__rc, first = ${JSON.stringify(first)}; if (first.ask) st.asks = st.asks.filter(a => a.id !== first.ask); else st.files = st.files.filter(f => f.name !== 'Reading draft ' + first.file + '.md');
                    for (let i = 0; i < 12; i++) st.asks.unshift({ kind: 'ask', board: 'place-team', board_label: 'place-team', id: st.next++, asker: 'Lead', text: 'New question ' + i + ' while the window is open', at: new Date(Date.now() - i * 1000).toISOString() });
                    return Promise.all([import(${S} + 'operator_asks.js').then(m => m.refreshOperatorAsks(true)), first.ask ? null : import(${S} + 'inbox_reviews.js').then(m => m.refreshReviews(true))]).then(() => true); })()`);
                await ev(framesJs(10));
                const held = await ev(`document.querySelectorAll('${T} .nl-row').length`);
                console.log(`${w} ${how}: anchor ${first.key} leaves; rows before ${before.rows}, with the window open ${held}`);
                if (how === 'close') await ev(`${V}.querySelector('.artifact-viewer-close').click(); true`); else await ev(`history.back(); true`);
                await waitFor(`!document.querySelector('#artifact-viewer:not([hidden])')`, 'the window closed', 8000);
                await waitFor(`[...document.querySelectorAll('${T} .nl-row')].some(r => r.textContent.includes('New question 0'))`, 'the questions posted during the window drawn', 8000);
                await ev(framesJs(20));
                const after = await ev(`(() => { const r = ${fileRow}; return { y: r ? Math.round(r.getBoundingClientRect().top) : null, rows: document.querySelectorAll('${T} .nl-row').length }; })()`);
                console.log(`${w} ${how}: row y ${before.y} -> ${after.y}, rows ${after.rows}`);
                if (after.y == null || Math.abs(after.y - before.y) > 1) failures.push(`${w} ${how}: the reviewed row moved ${after.y == null ? '(gone)' : after.y - before.y} px on close (${before.y} -> ${after.y})`);
            }
        }
        if (failures.length) { console.error('FAIL\n' + failures.join('\n')); process.exitCode = 1; } else console.log('PASS needs_anchor_leaves');
    } finally { await client.close(); }
})().catch(e => { console.error(e); process.exit(1); });
