// Another agent's post shows on an open team page at once (task #27468; Beta Tester 2: 5.8-8.9 s, the page's 10 s poll). A real board on the test server:
// five posts, each timed from the POST to its row on screen, median under 1 s at 1280 and 390; and nothing reads the board once the page is left.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const { removeBoards } = require('./helpers/board_cleanup');
const BASE = require('./test_base').BASE;
const { coralReady, framesJs } = require('./helpers/wait');

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const boards = [], problems = [];
    const api = (p, body) => ev(`fetch(${JSON.stringify(p)}, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: ${JSON.stringify(JSON.stringify(body))} }).then(r => r.status)`);
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        await Page.addScriptToEvaluateOnNewDocument({ source: "try { localStorage.setItem('coral.board.view', 'chat'); } catch (e) {}" });
        for (const [w, h, mobile] of [[1280, 900, false], [390, 844, true]]) {
            const at = `${w} px: `, B = `live-post-${w}-${Date.now().toString(36)}`;
            boards.push(B);
            await Emulation.setDeviceMetricsOverride({ width: w, height: h, deviceScaleFactor: 1, mobile });
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev);
            assert.equal(await api(`/api/board/${B}/subscribe`, { subscriber_id: 'dev-1', job_title: 'Developer', session_name: 'dev-1-s' }), 200);
            assert.equal(await api(`/api/board/${B}/messages`, { subscriber_id: 'dev-1', content: 'first' }), 200);
            // no install() here: it closes the live feed, which is what carries a post to this page
            await Page.navigate({ url: `${BASE}/board/${B}` }); await Page.loadEventFired(); await coralReady(ev);
            await waitFor(`document.querySelectorAll('#mb-messages .mb-message').length >= 1`, at + 'the team page', 15000);
            const took = [];
            for (let i = 1; i <= 5; i++) {
                await ev(framesJs(3, 700)); // the last row painted
                took.push(await ev(`new Promise(done => {
                    const box = document.getElementById('mb-messages'), words = 'live post ${i}', t0 = performance.now();
                    const seen = () => { if (box.textContent.includes(words)) { mo.disconnect(); done(Math.round(performance.now() - t0)); } };
                    const mo = new MutationObserver(seen); mo.observe(box, { childList: true, subtree: true, characterData: true });
                    setTimeout(() => { mo.disconnect(); done(15000); }, 15000); // timeout-ok: a post that never shows is a result, not a hang
                    fetch(${JSON.stringify(`/api/board/${B}/messages`)}, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ subscriber_id: 'dev-1', content: words }) });
                })`));
            }
            const median = [...took].sort((a, b) => a - b)[2];
            console.log(`${at}post to screen, ms: ${took.join(', ')} (median ${median})`);
            if (median >= 1000) problems.push(`${at}another agent's post took ${median} ms (median) to show`);
            // the page left: a post is not read
            await ev(`window.switchNavTab('docs'); window.__reads = 0; const f = window.fetch; window.fetch = (u, o) => { if (String(u).includes('${B}/messages/all')) window.__reads++; return f(u, o); }; true`);
            await ev(framesJs(3, 300));
            // the live feed's counter for this board, from the page's own state.js (the bundle's instance)
            const rev = `import([...document.scripts].map(s => s.src).find(n => n.includes('/app.js')).replace(/app\\.js.*/, 'state.js')).then(m => m.state.boardMsgsRev?.['${B}'] ?? 0)`;
            const before = await ev(rev);
            await api(`/api/board/${B}/messages`, { subscriber_id: 'dev-1', content: 'while away' });
            await waitFor(`${rev}.then(n => n > ${before})`, at + 'the live feed carrying the post made after leaving', 15000);
            await ev(framesJs(3, 300));
            const reads = await ev(`window.__reads`);
            if (reads) problems.push(`${at}the team page was left and still read the board ${reads} time(s)`);
        }
    } finally { await removeBoards(ev, boards).catch(() => {}); await client.close(); }
    assert.deepEqual(problems, [], 'posts are slow to show:\n  ' + problems.join('\n  '));
    console.log('PASS another agent\'s post shows on the open team page at once');
})().catch(e => { console.error(e); process.exit(1); });
