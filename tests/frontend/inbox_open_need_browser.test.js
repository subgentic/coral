// #13116: a link to one file of Needs you (a push notification) opened after a scan of every team, one after the other, about a second each through the Hub (20 s for the Operator), and a click during a scan waited for
// it and then ran a second. Eight stub teams, each answering after 500 ms: the item is opened from what the Inbox has, or from its own team's read when nothing is loaded (not from a scan of all eight); a scan reads
// at most four teams at once (and is a quarter of the serial time); a scan in flight is joined, not run twice.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;
const { coralReady } = require('./helpers/wait');

const TEAMS = ['t1', 't2', 't3', 't4', 't5', 't6', 't7', 't8'];
const HEX = t => (t.charCodeAt(1).toString(16) + 'a').padEnd(64, 'c').slice(0, 64);

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    try {
        await Page.enable(); await Emulation.setDeviceMetricsOverride({ width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
        await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        await Page.addScriptToEvaluateOnNewDocument({ source: `(() => { const real = window.fetch, TEAMS = ${JSON.stringify(TEAMS)}, HEX = t => (t.charCodeAt(1).toString(16) + 'a').padEnd(64, 'c').slice(0, 64);
            window.__r = { inflight: 0, max: 0, reads: {}, done: {}, delay: {}, projects: 0, legacy: 0 };
            const later = ms => new Promise(r => setTimeout(r, ms)); // sleep-ok: the stub team answers after a fixed time, as a team through the Hub does
            const json = b => new Response(JSON.stringify(b), { status: 200, headers: { 'Content-Type': 'application/json' } });
            window.fetch = (u, o) => { const originalURL = new URL(String(u), location.href);
                if (originalURL.pathname === '/api/team-artifacts') {
                    const key = originalURL.searchParams.has('waiting') ? 'attention' : originalURL.searchParams.has('team') || originalURL.searchParams.has('digest') ? 'target' : originalURL.searchParams.get('tag');
                    window.__r.reads[key] = (window.__r.reads[key] || 0) + 1;
                    const boards = Object.fromEntries(TEAMS.map(t => [t, [{id:'a-'+t,uri:'coral://artifacts/'+HEX(t),tags:['for review'],name:t+'.html',created_at:'2026-11-04T00:00:0'+t.slice(1)+'Z',available:true}]]));
                    const page = window.__reviewFixturePage(originalURL, location.href, boards);
                    window.__r.inflight++; window.__r.max = Math.max(window.__r.max, window.__r.inflight);
                    return later((window.__r.delay || {})[key] ?? 500).then(() => { window.__r.inflight--; window.__r.done[key] = (window.__r.done[key] || 0) + 1; return json(page); });
                }
                const url = window.__reviewFixtureURL(String(u), location.href), p = url.pathname;
                if (p === '/api/board/projects') { window.__r.projects++; return Promise.resolve(json(TEAMS.map(t => ({ project: t })))); }
                const m = /^\\/api\\/board\\/(t\\d)\\/artifacts$/.exec(p);
                if(m) window.__r.legacy++;
                if (m && url.searchParams.get('tag') === 'saved') return Promise.resolve(json({ artifacts: [], has_more: false }));
                if (m && url.searchParams.get('tag') === 'for review') { const t = m[1]; window.__r.reads[t] = (window.__r.reads[t] || 0) + 1; window.__r.inflight++; window.__r.max = Math.max(window.__r.max, window.__r.inflight);
                    return later(500).then(() => { window.__r.inflight--; return json({ has_more: false, artifacts: [{ id: 'a-' + t, uri: 'coral://artifacts/' + HEX(t), tags: ['for review'], name: t + '.html', created_at: '2026-11-04T00:00:0' + t.slice(1) + 'Z', available: true }] }); }); }
                return real(u, o); }; })();` });
        await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install();
        await coralReady(ev, 'startup', 'liveList', 'liveListLoaded', 'settings');
        const S = `(window.__coralStatic || '/static/')`;
        const reset = () => ev(`window.__r.inflight = 0; window.__r.max = 0; window.__r.reads = {}; true`);
        // UI Reviewer's SHOULD: the time is to the requested file's viewer on screen (openNeed does not await openReview, so a no-op would have passed), -1 when it is not there in 6 s
        const viewerShown = team => ev(`(async () => { const t0 = performance.now(); const L = await import(${S} + 'inbox_link.js'); await L.openNeed({ kind: 'review', server: '', team: '${team}', id: '${HEX(team)}' });
            for (;;) { const t = document.querySelector('.artifact-viewer-title'); if (t && t.checkVisibility() && t.textContent === '${team}.html') return Math.round(performance.now() - t0); if (performance.now() - t0 > 6000) return -1; await new Promise(r => setTimeout(r, 20)); } // sleep-ok: polling for the viewer to appear
        })()`);
        const time = expr => ev(`(async () => { const t0 = performance.now(); await (${expr}); return Math.round(performance.now() - t0); })()`);

        // 1: a link when nothing is loaded: the item's own team is read, not all eight (one team: 500 ms)
        // coral-hub's worst case (#13151): the first full scan is still running (the sidebar counts still 0) when the click comes
        // the scan's page answers after 4 s here, so the order says it, not the box's speed (task #23695: a 1500 ms limit tuned on the Mac failed on a 3.4x slower Linux box at 1786 ms)
        await ev(`(async () => { window.__r.delay = { 'for review': 4000 }; window.__r.done = {}; const M = await import(${S} + 'inbox_reviews.js'); window.__scan = M.refreshReviews(true); return true; })()`);
        const cold = await viewerShown('t3');
        const at = await ev(`({ scanDone: window.__r.done['for review'] || 0, own: window.__r.reads.target || 0 })`);
        console.log(`cold link: the viewer of t3.html on screen after ${cold} ms, ${JSON.stringify(at)}`);
        assert.ok(cold >= 0, "the requested file's viewer is on screen");
        assert.ok(at.own >= 1 && at.scanDone === 0, `a link opens from its own read while the scan is still out, not after it: ${JSON.stringify(at)}`);
        await ev(`window.__r.delay = {}; true`);
        await waitFor(`!window.__r.inflight`, 'the background scan ends', 15000);
        assert.equal(await ev(`window.__r.reads['for review']`), 1, 'cold click joins one protected review window');
        assert.equal(await ev(`window.__r.legacy`), 0, 'no per-board scans');

        // 2: one computer reads review and Saved pages concurrently, independent of team count
        await reset();
        const scan = await time(`(async () => { const M = await import(${S} + 'inbox_reviews.js'); await M.refreshReviews(true); })()`);
        const max = await ev(`window.__r.max`);
        console.log(`scan ${scan} ms, at most ${max} teams at once`);
        assert.equal(max, 2, 'review and Saved use two protected page windows for one computer');
        assert.ok(scan < 2400, `eight teams at 500 ms take about two rounds, not eight (4 s serial): ${scan} ms`);

        // 3: concurrent forced refreshes share the two protected windows
        await reset();
        await ev(`(async () => { const M = await import(${S} + 'inbox_reviews.js'); const a = M.refreshReviews(true), b = M.refreshReviews(true); await Promise.all([a, b]); return true; })()`);
        const reads = await ev(`window.__r.reads`);
        // #27075: the page still has the exact same digest, decision and version. A changed series is covered by artifact_viewer_newer_version (#17460).
        assert.deepEqual(reads, {'for review':1,saved:1,attention:1}, 'two forced refreshes share the page requests and an unchanged open file needs no additional lookup');
        assert.equal(await ev(`window.__r.legacy`), 0, 'refresh never scans boards');

        // 4: with the Inbox loaded, a link opens at once (the scan after it is in the background)
        await reset();
        const warm = await viewerShown('t5');
        console.log(`warm link: the viewer of t5.html on screen after ${warm} ms`);
        assert.ok(warm >= 0, "the requested file's viewer is on screen");
        assert.ok(warm < 400, `a link opens from the rows in hand, no scan first: ${warm} ms`);
        console.log('PASS');
    } finally { try { client.close(); } catch (e) {} }
})().catch(e => { console.error(e); process.exit(1); });
