// Task #26758: the Inbox's Needs you list does not rebuild a row's title while it sits idle. Live updates with unchanged content, the clock moving on (the 30 s tick) and a review re-read touch 0 title nodes,
// and the titles are the very same nodes afterwards (a selection in one survives). 1280 and 390, isolated dev server, real files waiting on a review.
const assert = require('node:assert/strict');
const os = require('node:os');
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;
const { coralReady, nextFrame, waitStable } = require('./helpers/wait');
const { removeBoards } = require('./helpers/board_cleanup');

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const api = (method, url, body) => ev(`fetch(${JSON.stringify(url)}, {method:${JSON.stringify(method)},headers:{'Content-Type':'application/json'},body:${JSON.stringify(JSON.stringify(body))}}).then(async r => ({ status: r.status, body: await r.json().catch(() => null) }))`);
    const launched = [], boards = [];
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        for (const [w, h, mobile] of [[1280, 900, false], [390, 844, true]]) {
            await Emulation.setDeviceMetricsOverride({ width: w, height: h, deviceScaleFactor: 1, mobile }); await Emulation.setTouchEmulationEnabled({ enabled: mobile });
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev);
            await ev(`localStorage.removeItem('coral.inbox.tab'); true`);
            const TEAM = `qa-idle-${w}-${Date.now() % 100000}`; boards.push(TEAM);
            const launch = await api('POST', '/api/sessions/launch', { working_dir: os.tmpdir(), agent_type: 'terminal', display_name: 'Idle Writer' });
            const sid = launch.body.session_id, sname = launch.body.session_name || launch.body.name; launched.push([sname, sid]);
            assert.ok(sid, `${w}: a session`);
            assert.ok((await api('POST', `/api/board/${TEAM}/subscribe`, { subscriber_id: 'Idle Writer', job_title: 'Writer', session_name: sname })).status < 300);
            for (let i = 0; i < 12; i++) {
                const up = await ev(`fetch('/api/agent/artifacts?session_id=${sid}&tag=for+review&question=Review+file+${i}', { method: 'POST', headers: { 'X-Artifact-Name': 'plan-${i}.md', 'X-Artifact-Media-Type': 'text/markdown' }, body: '# Plan ${i}\\n\\nWords to read in file ${i}.\\n' }).then(r => r.status)`);
                assert.ok(up < 300, `${w}: upload ${i}: ${up}`);
            }
            // agents waiting too (mocked, as the live feed brings them: fresh objects with the same words on every publish)
            await ev(`(() => { const entry = window.__m.entry.bind(window.__m); window.__since = new Date(Date.now() - 20 * 60000).toISOString();
                window.__m.entry = a => ({ ...entry(a), board_job_title: 'QA Engineer', waiting_for_input: true, waiting_kind: 'question', waiting_since: window.__since, waiting_summary: 'Does the slice pass the gate? ' + a.name });
                for (const [n, id] of [['qa', 'qa-id'], ['qb', 'qb-id'], ['qc', 'qc-id']]) window.__m.add(n, n.toUpperCase(), 4, { sleeping: false, board_project: ${JSON.stringify(TEAM)}, session_id: id }); return true; })()`);
            await waitFor(`(window.__qaState && window.__qaState.liveSessions || []).length >= 3`, `${w}: the mock agents`, 8000);
            await ev(`window.__refresh = () => { window.__qaState.liveSessions = window.__qaState.liveSessions.map(s => window.__m.agents[s.session_id] ? { ...s, ...window.__m.entry(window.__m.agents[s.session_id]) } : { ...s }); }; window.__refresh(); import((window.__coralStatic || '/static/') + 'inbox_tab.js').then(m => m.updateInboxTab()); true`);
            await ev(`import((window.__coralStatic || '/static/') + 'nav.js').then(async n => { const r = await import((window.__coralStatic || '/static/') + 'routes.js'); await n.go(r.parse('/inbox/needs')); return true; })`);
            await waitFor(`document.querySelectorAll('article.ir-row .ir-title').length >= 10`, `${w}: the Inbox's Needs you shows the files`, 15000);
            await waitFor(`(() => { const n = document.querySelectorAll('article.ir-row *').length; if (window.__n !== n) { window.__n = n; window.__nAt = performance.now(); return false; } return performance.now() - window.__nAt > 1500; })()`, `${w}: the page has settled`, 12000);
            if (!mobile) await ev(`document.querySelector('article.ir-row.nl-question')?.scrollIntoView({block:'center'}); true`);
            if (!mobile) await waitFor(`document.querySelectorAll('article.ir-row .ir-title .glossary-word').length >= 1`, `${w}: a question's title carries a glossary word (slice, gate)`, 10000); // a phone draws meanings only in an opened post
            await waitFor(`(() => { const n = document.querySelectorAll('article.ir-row *').length; if (window.__n2 !== n) { window.__n2 = n; window.__n2At = performance.now(); return false; } return performance.now() - window.__n2At > 1000; })()`, `${w}: the words are drawn and the page is quiet`, 8000);
            await ev(`(() => { window.__titles = [...document.querySelectorAll('article.ir-row .ir-title')]; window.__titleMut = 0; window.__titleAdds = 0;
                new MutationObserver(ms => { for (const m of ms) { if (m.target.closest && m.target.closest('.ir-title')) window.__titleMut++; for (const n of m.addedNodes) if (n.nodeType === 1 && (n.matches('.ir-title') || n.querySelector('.ir-title'))) window.__titleAdds++; } }).observe(document.body, { childList: true, subtree: true, characterData: true });
                const real = Date.now; window.__skew = 0; Date.now = () => real() + window.__skew; return true; })()`);
            const tick = async n => { for (let i = 0; i < n; i++) { await ev(`window.__skew += 31000; window.__refresh(); document.dispatchEvent(new CustomEvent('coral:needs-updated')); import((window.__coralStatic || '/static/') + 'inbox_tab.js').then(m => m.updateInboxTab()).then(() => true)`); await nextFrame(ev); } };
            await tick(8);
            // an age moving on in a row (its time node's words change in place): the title beside it is not drawn again (the glossary's watcher redrew a row's words on ANY change inside the row)
            await ev(`document.querySelectorAll('article.ir-row time.ir-time').forEach((t, i) => { t.textContent = 'tick ' + i; }); true`);
            await waitStable(ev, 'window.__titleMut', 'the titles are quiet', 400);
            const got = await ev(`({ mut: window.__titleMut, adds: window.__titleAdds, kept: window.__titles.every(t => t.isConnected), n: window.__titles.length })`);
            assert.equal(got.mut, 0, `${w}: 8 idle updates and a re-read touch 0 title nodes: ${JSON.stringify(got)}`);
            assert.ok(got.kept && got.adds === 0, `${w}: every title is the same node as before: ${JSON.stringify(got)}`);
        }
        console.log('PASS inbox_needs_titles_idle');
    } finally { for (const [n, id] of launched) await api('POST', `/api/sessions/live/${encodeURIComponent(n)}/kill`, { agent_type: 'terminal', session_id: id }).catch(() => {}); await removeBoards(ev, boards).catch(() => {}); await client.close(); }
})().catch(e => { console.error(e); process.exit(1); });
