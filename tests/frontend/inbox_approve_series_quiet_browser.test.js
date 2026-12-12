// Approving (or denying, dismissing, saving) a file whose earlier versions cannot be read or cleared says only what the decision was (task #25886, the Operator via coral-hub: "We don't need to show this warning, it's confusing"). The newest version is version 3 of a
// series, so the approval reads the series' versions; that read fails (a fake route answers 500), the approval still stands, the toast is the usual one, and no red banner says "Earlier versions could not be read".
// A real approve failure still shows its error. 1280 and 390, against the isolated dev server with the review routes faked.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;
const { coralReady } = require('./helpers/wait');
const { expandGoals } = require('./helpers/needs_ledger');
const { removeBoards } = require('./helpers/board_cleanup');
(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const team = 'approve-quiet-' + Date.now().toString(36);
    const row = name => `[...document.querySelectorAll('#group-table-view .nl-row')].find(r=>r.getClientRects().length&&r.textContent.includes(${JSON.stringify(name)}))`;
    const toasts = () => ev(`[...document.querySelectorAll('.toast')].map(t=>({text:t.textContent.trim(),error:t.classList.contains('error')}))`);
    const approve = async name => {
        await ev(`(${row(name)}).querySelector('.nl-file-open').click();true`);
        // ready = Approve is shown and enabled: it is hidden until the file's review state has loaded, and the handler ignores a click while there is no review (a script can click a hidden button, a person cannot)
        await waitFor(`(() => { const b = document.querySelector('.artifact-review-approve'); return !!b && !b.hidden && b.getClientRects().length > 0 && b.disabled === false; })()`, 'the viewer is ready before Approve');
        await ev(`document.querySelector('.artifact-review-approve').click();true`);
    };
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        for (const width of [1280, 390]) {
            await Emulation.setDeviceMetricsOverride({ width, height: 900, deviceScaleFactor: 1, mobile: width === 390 });
            await Emulation.setTouchEmulationEnabled({ enabled: width === 390 });
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install();
            await coralReady(ev, 'startup', 'liveList', 'liveListLoaded', 'settings');
            assert.equal(await ev(`fetch('/api/board/${team}/subscribe',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({subscriber_id:'Plan Writer',job_title:'Writer'})}).then(r=>r.status)`), 200);
            await ev(`(() => {
                localStorage.removeItem('coral-inbox-needs-filters');
                window.__seriesReads = 0; window.__decisions = []; window.__reviewFail = false;
                window.__reviewItems = [1, 2].map(i => ({ id: (40 + i).toString(16).padStart(64, '0'), name: 'Plan ' + i + '.md', media_type: 'text/markdown', size: 30, created_at: new Date(Date.now() - (10 - i) * 60000).toISOString(), task_id: 0, source: 'upload', available: true, session_id: 'writer-a', produced_by: 'Plan Writer', tags: ['for review'], series_id: 'series-' + i, version: 3, versions: 3 }));
                const original = window.fetch, json = (body, status = 200) => Promise.resolve(new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } }));
                window.fetch = (url, opts = {}) => {
                    const pu = new URL(String(url), location.href), page = pu.pathname === '/api/team-artifacts' ? window.__reviewFixturePage(pu, location.href, { '${team}': window.__reviewItems }) : null; if (page) return json(page);
                    const u = window.__reviewFixtureURL(String(url), location.origin);
                    if (u.pathname.endsWith('/review-drafts')) return json({ drafts_supported: false, drafts: [], count: 0, revision: 0, can_write: false, can_send: false });
                    if (u.pathname.startsWith('/api/artifacts/series/')) { window.__seriesReads++; return json({ error: 'boom' }, 500); } // the read of earlier versions fails
                    if (u.pathname === '/api/board/${team}/artifacts') return json({ project: '${team}', artifacts: window.__reviewItems.filter(a => !u.searchParams.has('tag') || a.tags.includes(u.searchParams.get('tag'))), has_more: false });
                    if (u.pathname.startsWith('/api/board/${team}/artifacts/') && u.pathname.endsWith('/review') && opts.method === 'POST') {
                        if (window.__reviewFail) return json({ error: 'The review could not be saved' }, 500);
                        const id = u.pathname.split('/').at(-2); window.__decisions.push({ id, decision: JSON.parse(opts.body).decision });
                        window.__reviewItems = window.__reviewItems.filter(a => a.id !== id); return json({ id, state: 'approved', changed: true, tags: ['approved'], delivered: true, to: 'Plan Writer' });
                    }
                    if (u.pathname.startsWith('/api/board/${team}/artifacts/') && u.pathname.endsWith('/tags')) return json({ tags: JSON.parse(opts.body).tags });
                    if (u.pathname.startsWith('/api/artifacts/') && /^[0-9a-f]{64}$/.test(u.pathname.split('/')[3])) return Promise.resolve(new Response('# The plan', { headers: { 'Content-Type': 'text/plain' } }));
                    return original(url, opts);
                }; return true;
            })()`);
            await ev(`window.switchNavTab('hub-inbox');import((window.__coralStatic||'/static/')+'inbox_tab.js').then(m=>m.selectInboxTab('needs')).then(()=>true)`);
            await waitFor(`!!(${row('Plan 1.md')})`, width + ': the file is in Needs you', 15000);
            await expandGoals(ev, waitFor);
            await ev(`document.querySelectorAll('.toast').forEach(t=>t.remove());true`);
            await approve('Plan 1.md');
            await waitFor(`window.__decisions.some(d=>d.decision==='approve')`, width + ': the approval is sent', 8000);
            await waitFor(`[...document.querySelectorAll('.toast')].some(t=>t.textContent.includes('Approved'))`, width + ': the approve toast', 8000);
            const got = await toasts(), reads = await ev(`window.__seriesReads`);
            assert.ok(reads >= 1, width + ': the earlier versions were read, and that read failed: ' + reads);
            assert.ok(got.some(t => /^Approved\. Plan Writer was told\./.test(t.text) && !t.error), width + ': the usual toast: ' + JSON.stringify(got));
            assert.ok(!got.some(t => t.error || /Earlier versions|could not be read|remain in Needs you/.test(t.text)), width + ': no red banner about earlier versions: ' + JSON.stringify(got));
            // Deny, Dismiss and Save for later say the same: their words, nothing of earlier versions they could not read or clear (coral-hub's wider ask)
            const others = [];
            for (const [say, out] of [['sayDenied', { earlier: { settled: 0, failed: 1, reason: 'Earlier versions could not be read.' } }], ['sayIgnored', { earlier: { done: 0, failed: 2 } }], ['saySaved', { earlier: { done: 1, failed: 1 } }]]) {
                await ev(`document.querySelectorAll('.toast').forEach(t => t.remove()); import((window.__coralStatic||'/static/')+'artifact_review.js').then(m => { const out = ${JSON.stringify(out)}; if ('${say}' === 'sayDenied') m.sayDenied('Plan 9.md', out); else m['${say}']('${team}', { name: 'Plan 9.md', team: '${team}' }, out); return true; })`);
                await waitFor(`[...document.querySelectorAll('.toast')].some(t => t.textContent.includes('Plan 9.md'))`, width + ' ' + say + ': its toast', 6000);
                others.push([say, await ev(`[...document.querySelectorAll('.toast')].map(t => t.textContent.trim())`)]);
            }
            assert.ok(others.every(([, t]) => t.some(x => /^(Denied|Dismissed: |Saved for later: )/.test(x)) && !t.some(x => /earlier version|Earlier versions|remain in Needs you|could not be/.test(x))), width + ': Deny, Dismiss and Save say nothing of earlier versions: ' + JSON.stringify(others));
            // a real approve failure still says so
            await ev(`window.__reviewFail=true;document.querySelectorAll('.toast').forEach(t=>t.remove());true`);
            await approve('Plan 2.md');
            await waitFor(`/could not be saved/.test(document.body.textContent)`, width + ': a refused approval shows its error', 8000);
            assert.ok(!(await ev(`window.__decisions.some(d=>d.id===window.__reviewItems.find(a=>a.name==='Plan 2.md')?.id)`)), width + ': nothing was decided');
            console.log('PASS ' + width + ': ' + JSON.stringify(got));
        }
        console.log('PASS inbox_approve_series_quiet');
    } finally { await removeBoards(ev, [team]).catch(() => {}); await client.close().catch(() => {}); }
})().catch(e => { console.error(e); process.exit(1); });
