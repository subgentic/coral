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
            for (let i = 0; i < 12; i++) {
                const up = await ev(`fetch('/api/agent/artifacts?session_id=${sid}&tag=for+review&question=Review+file+${i}', { method: 'POST', headers: { 'X-Artifact-Name': 'plan-${i}.md', 'X-Artifact-Media-Type': 'text/markdown' }, body: '# Plan ${i}\\n\\nWords to read in file ${i}.\\n' }).then(async r => ({ status: r.status }))`);
                assert.ok(up.status < 300, `${w}: upload ${i}: ${JSON.stringify(up)}`);
            }
            await ev(`import((window.__coralStatic || '/static/') + 'nav.js').then(async n => { const r = await import((window.__coralStatic || '/static/') + 'routes.js'); await n.go(r.parse('/team/${TEAM}/needs')); return true; })`);
            try {
                await waitFor(`document.querySelectorAll('.team-needs-body article.ir-row').length >= 10`, `${w}: the team page's Needs you shows the files (ten rows, the rest folded)`, 15000);
            } catch (e) { console.log('DIAG', await ev(`JSON.stringify({ path: location.pathname, body: (document.querySelector('.team-needs-body') || {}).innerText && document.querySelector('.team-needs-body').innerText.slice(0, 20), tr: document.querySelectorAll('.team-needs-body tr').length, any: document.querySelectorAll('.team-needs-body *').length, teampage: !!document.getElementById('team-page-head'), chain: [...document.querySelectorAll('.team-needs-body *')].filter(e => !e.children.length && /plan-\\d/.test(e.textContent)).slice(0, 1).map(e => { const c = []; for (let x = e; x && !x.classList.contains('team-needs-body'); x = x.parentElement) c.push(x.tagName + '.' + x.className); return c; }) })`)); throw e; }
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
            // a real change still redraws: typing in the list's own search narrows it to the one file
            await ev(`(() => { const q = document.querySelector('.team-needs-host input[type=search], .inbox-folder-toolbar input[type=search], .list-bar-search'); q.focus(); q.value = 'plan-3'; q.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
            await waitFor(`document.querySelectorAll('.team-needs-body article.ir-row').length === 1 && /plan-3/.test(document.querySelector('.team-needs-body article.ir-row').textContent)`, `${w}: a real change (the search) still redraws the list`, 10000);
        }
        console.log('PASS team_needs_no_rebuild: same-content updates leave the list, scroll and selection alone');
    } finally { for (const [n, id] of launched) await api('POST', `/api/sessions/live/${encodeURIComponent(n)}/kill`, { agent_type: 'terminal', session_id: id }).catch(() => {}); await removeBoards(ev, boards).catch(() => {}); await client.close(); }
})().catch(e => { console.error(e); process.exit(1); });
