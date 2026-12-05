// Dismiss on a question to the Operator (#11552, the approved action set): an ask has an Dismiss beside Reply, a `wait --operator` (no ask row, no close route) has none; Dismiss calls the board's close route with the fixed note
// "Dismissed by the operator" and nothing else (no message, no reply), the question leaves Needs you and a toast offers Undo, which calls the route with undo:true and brings the question back; the focus goes to the
// next row. The asks and the close route stubbed in the page, as the Lead's server answers. 1440 (the ledger, #22094) and 390 (the phone's rows).
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;
const { coralReady, framesJs } = require('./helpers/wait');
const { installGuard, reached } = require('./helpers/silent_dismiss');

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const failures = [];
    const check = (ok, what) => { if (!ok) { failures.push(what); console.error(what); } };
    const T = '#group-table-view';
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        for (const [w, h, mobile] of [[1440, 800, false], [390, 800, true]]) {
            const at = `${w} px: `;
            await Emulation.setDeviceMetricsOverride({ width: w, height: h, deviceScaleFactor: 1, mobile }); await Emulation.setTouchEmulationEnabled({ enabled: mobile });
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev);
            await ev(`(() => { window.__asks = [{ board: 'team', kind: 'ask', id: 41, asker: 'Lead', text: 'Which port should the test server use?', at: '2026-10-31T01:00:00Z' }, { board: 'team', kind: 'ask', id: 42, asker: 'Docs', text: 'Which heading style?', at: '2026-10-31T02:00:00Z' }, { board: 'team', kind: 'wait', id: 7, asker: 'Dev', text: 'may I delete the old table?', at: '2026-10-31T03:00:00Z' }];
                window.__calls = []; const orig = window.fetch.bind(window);
                window.fetch = (u, o) => { const url = String(u), method = (o && o.method) || 'GET'; const json = (b, status = 200) => Promise.resolve(new Response(JSON.stringify(b), { status, headers: { 'Content-Type': 'application/json' } }));
                    if (url === '/api/operator-asks') return window.__holdRead ? new Promise(resolve => window.__readRelease = () => resolve(new Response(JSON.stringify(window.__asks), {headers:{'Content-Type':'application/json'}}))) : json(window.__asks);
                    const m = url.match(/^\\/api\\/board\\/team\\/asks\\/(\\d+)\\/close$/);
                    if (m && method === 'POST') { if(window.__refuse) return json({error:'Not allowed'},403); const body = JSON.parse(o.body); window.__calls.push({ id: Number(m[1]), body });
                        if (body.undo) { if (!window.__closed) window.__closed = []; const a = window.__closed.find(x => x.id === Number(m[1])); if (a) { window.__asks.push(a); window.__closed = window.__closed.filter(x => x !== a); } return json({ ok: true, reopened: true }); }
                        window.__holdRead = true; const a = window.__asks.find(x => x.id === Number(m[1])); window.__asks = window.__asks.filter(x => x !== a); (window.__closed = window.__closed || []).push(a); return json({ ok: true, closed_by: 'Operator' }); }
                    return orig(u, o); }; return true; })()`);
            await installGuard(ev);
            await ev(`window.switchNavTab('hub-inbox'); true`);
            await waitFor(`document.querySelectorAll('${T} .nl-row').length === 3`, at + 'three rows of Needs you', 10000);
            const ignores = await ev(`[...document.querySelectorAll('${T} button[aria-label^="Dismiss the question of"]')].map(b => b.getAttribute('aria-label'))`);
            check(JSON.stringify(ignores.sort()) === JSON.stringify(['Dismiss the question of Docs', 'Dismiss the question of Lead']), at + 'both asks have a direct Dismiss, the wait has none');
            check(await ev(`[...document.querySelectorAll('${T} .nl-row.nl-question')].every(r => r.querySelectorAll('.nl-more-toggle').length <= 1)`), at + 'one ⋯ menu at most on a question row (the ledger'+"'"+'s own; Dismiss is a direct button besides)');
            await ev(`window.__goneAt = null; const observer = new MutationObserver(() => { if(!document.querySelector('${T} button[aria-label="Answer the question of Lead"]')) { window.__goneAt = performance.now(); observer.disconnect(); } }); observer.observe(document.querySelector('${T}'), {childList:true,subtree:true}); document.querySelector('${T} .nl-row:has(button[aria-label="Dismiss the question of Lead"]) .ir-more').click(); true`);
            await waitFor(`!![...document.querySelectorAll('[role=menuitem]')].find(b => b.textContent.trim() === 'Dismiss' && b.getClientRects().length)`, at+'Dismiss menu');
            await ev(`window.__dismissAt = performance.now(); [...document.querySelectorAll('[role=menuitem]')].find(b => b.textContent.trim() === 'Dismiss' && b.getClientRects().length).click(); true`);
            await waitFor(`window.__goneAt !== null`, at+'confirmed close leaves before the list read', 100).catch(() => {});
            const elapsed = await ev(`window.__goneAt === null ? null : window.__goneAt - window.__dismissAt`);
            check(elapsed !== null && elapsed < 100, at+'confirmed close removes row in <100ms while reconciliation is held: '+elapsed);
            await ev(`window.__holdRead = false; window.__readRelease?.(); true`);
            await waitFor(`!document.querySelector('${T} button[aria-label="Answer the question of Lead"]')`, at+'reconciled close',8000);
            await ev(framesJs(6));
            const calls = await ev(`window.__calls`);
            check(calls.length === 1 && calls[0].id === 41 && calls[0].body.note === 'Dismissed by the operator' && !calls[0].body.undo, at + 'one close call with the fixed note: ' + JSON.stringify(calls));
            check((await reached(ev)).length === 0, at + 'nothing was posted to the board: ' + JSON.stringify(await reached(ev)));
            const toast = await ev(`(() => { const t = [...document.querySelectorAll('.toast')].find(x => /Dismissed "Which port should the test server use.*from Lead/.test(x.textContent)); return t ? { undo: !!([...t.querySelectorAll('button')].find(b => b.textContent.trim() === 'Undo')) } : null; })()`);
            check(!!toast && toast.undo, at + 'a toast says it, with Undo: ' + JSON.stringify(toast));
            check(await ev(`document.querySelectorAll('${T} .nl-row').length === 2`), at + 'two rows are left');
            await ev(`[...document.querySelectorAll('.toast')].find(x => /Dismissed "Which port should the test server use.*from Lead/.test(x.textContent)).querySelectorAll('button').forEach(b => { if (b.textContent.trim() === 'Undo') b.click(); }); true`);
            await waitFor(`!!document.querySelector('${T} button[aria-label="Answer the question of Lead"]')`, at + 'Undo brings the question back', 8000).catch(() => {});
            const all = await ev(`window.__calls`);
            check(all.length === 2 && all[1].body.undo === true && !all[1].body.note, at + 'Undo is the same route with undo:true and no note: ' + JSON.stringify(all));
            check((await reached(ev)).length === 0, at + 'nor did Undo post anything');
            await ev(`window.__refuse = true; document.querySelector('${T} button[aria-label="Dismiss the question of Lead"]').click(); true`);
            await waitFor(`/Not allowed/.test(document.querySelector('${T}').textContent)`, at+'refusal is visible');
            check(await ev(`!!document.querySelector('${T} button[aria-label="Answer the question of Lead"]')`), at+'refused close keeps its row');
            await ev(`window.__refuse = false; window.__asks.push({...window.__asks.find(a=>a.id===41),id:43}); import((window.__coralStatic||'/static/')+'operator_asks.js').then(m=>m.refreshOperatorAsks(true)); true`);
            await waitFor(`import((window.__coralStatic||'/static/')+'operator_asks.js').then(m=>m.operatorAsks().some(a=>a.id===41 && a.duplicates.some(d=>d.id===43)))`, at+'duplicate sources are grouped');
            await ev(`document.querySelector('${T} button[aria-label="Dismiss the question of Lead"]').click(); true`);
            await waitFor(`window.__holdRead`,at+'duplicate primary close succeeds');
            await ev(`window.__holdRead = false; window.__readRelease?.(); true`);
            await waitFor(`!!document.querySelector('${T} button[aria-label="Answer the question of Lead"]')`,at+'other duplicate source remains');
            check(await ev(`!window.__calls.some(c=>c.id===43) && window.__asks.some(a=>a.id===43)`), at+'dismissing one source never closes the duplicate');

        }
    } finally { await client.close(); }
    if (failures.length) { console.error(failures.join('\n')); process.exit(1); }
    console.log('inbox_ask_ignore_browser: ok');
})().catch(e => { console.error(e); process.exit(1); });
