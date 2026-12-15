// Task #26708: the team page's Needs you list is not rebuilt while live updates bring nothing new. Twelve live-list updates with the same content (fresh objects, the same words, then the same event the
// socket sends) add 0 nodes under the list, call scrollIntoView 0 times, and every row is still the very same node afterwards (so a text selection or hover on it survives). A real change (a new waiting question) still redraws.
// 1280 and 390, isolated dev server; the agents are mocked (window.__m), no live agent.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;
const { removeBoards } = require('./helpers/board_cleanup');
const { coralReady } = require('./helpers/wait');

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
            // real files waiting on a review, uploaded as the team's agent does (so the list is the review rows' list, with its paging and its refresh on every live update)
            const TEAM = `qa-norebuild-${w}-${Date.now() % 100000}`;
            const launch = await api('POST', '/api/sessions/launch', { working_dir: require('node:os').tmpdir(), agent_type: 'terminal', display_name: 'Rebuild Writer' });
            const sid = launch.body.session_id, sname = launch.body.session_name || launch.body.name; launched.push([sname, sid]); boards.push(TEAM);
            assert.ok(sid, `${w}: a session`);
            assert.ok((await api('POST', `/api/board/${TEAM}/subscribe`, { subscriber_id: 'Rebuild Writer', job_title: 'Writer', session_name: sname })).status < 300);
            // an agent waiting on the team too (mocked), so a row carries a ticking age ("30m ago")
            await ev(`(() => { const entry = window.__m.entry.bind(window.__m); window.__since = new Date(Date.now() - 30 * 60000).toISOString();
                window.__m.entry = a => ({ ...entry(a), board_job_title: 'QA Engineer', waiting_for_input: true, waiting_kind: 'permission', waiting_since: window.__since, waiting_summary: 'Wants to run a command' });
                window.__m.add('qa', 'A', 4, { sleeping: false, board_project: ${JSON.stringify(TEAM)}, session_id: 'qa-id' }); return true; })()`);
            await waitFor(`(window.__qaState && window.__qaState.liveSessions || []).some(s => s.session_id === 'qa-id')`, `${w}: the mock agent`, 8000);
            await ev(`window.__qaState.liveSessions = window.__qaState.liveSessions.map(s => s.session_id === 'qa-id' ? { ...s, ...window.__m.entry(window.__m.agents[s.session_id]) } : s); import((window.__coralStatic || '/static/') + 'inbox_tab.js').then(m => m.updateInboxTab()); true`);
            for (let i = 0; i < 12; i++) {
                const up = await ev(`fetch('/api/agent/artifacts?session_id=${sid}&tag=for+review&question=Review+file+${i}', { method: 'POST', headers: { 'X-Artifact-Name': 'plan-${i}.md', 'X-Artifact-Media-Type': 'text/markdown' }, body: '# Plan ${i}\\n\\nWords to read in file ${i}.\\n' }).then(async r => ({ status: r.status }))`);
                assert.ok(up.status < 300, `${w}: upload ${i}: ${JSON.stringify(up)}`);
            }
            await ev(`import((window.__coralStatic || '/static/') + 'nav.js').then(async n => { const r = await import((window.__coralStatic || '/static/') + 'routes.js'); await n.go(r.parse('/team/${TEAM}/needs')); return true; })`);
            try {
                await waitFor(`document.querySelectorAll('.team-needs-body article.ir-row').length >= 10`, `${w}: the team page's Needs you shows the files (ten rows, the rest folded)`, 15000);
            } catch (e) { throw e; }
            await waitFor(`(() => { const b = document.querySelector('.team-needs-body'); if (!b) return false; const n = b.querySelectorAll('*').length; if (window.__n !== n) { window.__n = n; window.__nAt = performance.now(); return false; } return performance.now() - window.__nAt > 1200; })()`, `${w}: the page has settled`, 12000);
            // watch the list: nodes added, scrollIntoView calls; select a row's words
            await ev(`(() => { window.__adds = 0; window.__sciv = 0; const o = Element.prototype.scrollIntoView; Element.prototype.scrollIntoView = function (...a) { window.__sciv++; return o.apply(this, a); };
                new MutationObserver(ms => { for (const m of ms) window.__adds += m.addedNodes.length; }).observe(document.querySelector('.team-needs-body'), { childList: true, subtree: true });
                window.__rows = [...document.querySelectorAll('.team-needs-body article.ir-row')]; window.__leaves = window.__rows.map(r => [...r.querySelectorAll('*')].find(e => !e.children.length && e.textContent.trim().length > 5)); return window.__rows.length; })()`);
            assert.ok(await ev(`window.__rows.length >= 10 && window.__leaves.every(Boolean)`), `${w}: ten rows to keep an eye on`);
            const churn = n => ev(`(async () => { for (let i = 0; i < ${n}; i++) { document.dispatchEvent(new CustomEvent('coral:needs-updated')); await import((window.__coralStatic || '/static/') + 'inbox_tab.js').then(m => m.updateInboxTab()); await new Promise(r => queueMicrotask(r)); } return true; })()`);
            await churn(12); await require('./helpers/wait').nextFrame(ev);
            const got = await ev(`({ adds: window.__adds, sciv: window.__sciv, rowsKept: window.__rows.every(r => r.isConnected) && window.__leaves.every(l => l.isConnected) })`);
            assert.equal(got.adds, 0, `${w}: 12 updates with the same content add 0 nodes to the list: ${JSON.stringify(got)}`);
            assert.equal(got.sciv, 0, `${w}: and call scrollIntoView 0 times: ${JSON.stringify(got)}`);
            assert.ok(got.rowsKept, `${w}: every row and its words are the same nodes as before (a selection or hover on them survives): ${JSON.stringify(got)}`);
            // other teams' goals come back in another order (they get activity): nothing here is drawn from them, so nothing is rebuilt
            const OTHERS = [`qa-other-a-${w}-${Date.now() % 100000}`, `qa-other-b-${w}-${Date.now() % 100000}`]; boards.push(...OTHERS);
            for (const o of OTHERS) { assert.ok((await api('POST', `/api/board/${o}/subscribe`, { subscriber_id: 'Orchestrator', job_title: 'Orchestrator', session_name: o })).status < 300);
                const g = await api('POST', `/api/board/${o}/goals`, { subscriber_id: 'Operator', title: 'Goal of ' + o, outcome: 'An outcome', done_when: 'it is true' }); assert.equal(g.status, 201, JSON.stringify(g)); }
            await ev(`(() => { window.__goalReads = 0; window.__flip = false; const prev = window.fetch.bind(window); window.fetch = async (u, o) => { const r = await prev(u, o); const url = new URL(String(u), location.href); if (!/^\\/api\\/goals$/.test(url.pathname) || !r.ok) return r; window.__goalReads++; const j = await r.clone().json().catch(() => null); if (!j || !window.__flip) return r; const out = Array.isArray(j) ? [...j].reverse() : Object.fromEntries(Object.entries(j).map(([k, v]) => [k, Array.isArray(v) ? [...v].reverse() : v])); return new Response(JSON.stringify(out), { status: r.status, headers: { 'content-type': 'application/json' } }); }; return true; })()`);
            const goalsMoved = async flip => { const before = await ev('window.__goalReads'); await ev(`window.__flip = ${flip}; import((window.__coralStatic || '/static/') + 'goals_feed.js').then(m => { window.__seq = (window.__seq || 100) + 1; m.publishGoalsBrief({ ${OTHERS.map(o => `[${JSON.stringify(o)}]: { open: 1, seq: window.__seq }`).join(', ')} }); }); true`);
                await waitFor(`window.__goalReads > ${before}`, `${w}: the goals are read again`, 8000); await require('./helpers/wait').nextFrame(ev); };
            // the Inbox's own pane is in the page under the team page (the walk that found this had it so): its goals poll is what reads them
            assert.ok(await ev(`(() => { const l = document.getElementById('inbox-local'); if (!l) return false; l.hidden = false; return true; })()`), `${w}: the Inbox pane is in the page`);
            await ev(`window.__adds = 0; true`);
            await goalsMoved(true); await goalsMoved(false); await goalsMoved(true); await churn(2); await require('./helpers/wait').nextFrame(ev);
            const moved = await ev(`({ adds: window.__adds, rowsKept: window.__rows.every(r => r.isConnected), reads: window.__goalReads })`);
            assert.equal(moved.adds, 0, `${w}: three re-reads of other teams' goals in a new order add 0 nodes: ${JSON.stringify(moved)}`);
            assert.ok(moved.rowsKept, `${w}: and every row is the same node: ${JSON.stringify(moved)}`);
            // the clock moves on 40 s (the review query goes stale after 30 s and is read again) and the age ticks over: no row leaves, the age words change in place
            await ev(`(() => { const real = Date.now; window.__skew = 40000; Date.now = () => real() + window.__skew; window.__ageNode = document.querySelector('.team-needs-body [data-row-key="local:qa-id"] time.ir-time'); window.__ageBefore = window.__ageNode && window.__ageNode.textContent; window.__ageRow = window.__ageNode && window.__ageNode.closest('article.ir-row'); window.__removedRows = 0; new MutationObserver(ms => { for (const m of ms) for (const n of m.removedNodes) if (n.nodeType === 1 && (n.matches('article.ir-row') || n.querySelector('article.ir-row'))) window.__removedRows++; }).observe(document.querySelector('.team-needs-body'), { childList: true, subtree: true }); return !!window.__ageNode; })()`);
            assert.ok(await ev(`!!window.__ageNode && /ago/.test(window.__ageBefore)`), `${w}: the waiting agent's row shows an age: ${await ev('window.__ageBefore')}`);
            await ev('window.__skew = 120000; true');
            await churn(3); await ev(`new Promise(r => setTimeout(r, 0))`); await require('./helpers/wait').nextFrame(ev);
            await waitFor(`window.__ageNode.textContent !== window.__ageBefore`, `${w}: the age words move on in place`, 5000);
            const aged = await ev(`({ removed: window.__removedRows, sameNode: window.__ageNode.isConnected && window.__ageRow.isConnected, rowsKept: window.__rows.every(r => r.isConnected), now: window.__ageNode.textContent, before: window.__ageBefore })`);
            assert.equal(aged.removed, 0, `${w}: no row leaves the list while the age ticks and the review query is read again: ${JSON.stringify(aged)}`);
            assert.ok(aged.sameNode && aged.rowsKept, `${w}: the rows and the age element are the very same nodes: ${JSON.stringify(aged)}`);
            // a real change still redraws: typing in the list's own search narrows it to the one file
            await ev(`(() => { const q = document.querySelector('.team-needs-host input[type=search], .inbox-folder-toolbar input[type=search], .list-bar-search'); q.focus(); q.value = 'plan-3'; q.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
            await waitFor(`document.querySelectorAll('.team-needs-body article.ir-row').length === 1 && /plan-3/.test(document.querySelector('.team-needs-body article.ir-row').textContent)`, `${w}: a real change (the search) still redraws the list`, 10000);
        }
        console.log('PASS team_needs_no_rebuild: same-content updates leave the list, scroll and selection alone');
    } finally { for (const [n, id] of launched) await api('POST', `/api/sessions/live/${encodeURIComponent(n)}/kill`, { agent_type: 'terminal', session_id: id }).catch(() => {}); await removeBoards(ev, boards).catch(() => {}); await client.close(); }
})().catch(e => { console.error(e); process.exit(1); });
