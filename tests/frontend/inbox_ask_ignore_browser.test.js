// Dismiss on a question to the Operator (#11552, the approved action set; task #27128: the row's hover or its ⋯ menu): an ask has a Dismiss, a `wait --operator` (no ask row, no close route) has none; Dismiss calls the board's close route with the fixed note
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
                    if (url === '/api/operator-asks') return window.__holdRead ? new Promise(resolve => window.__readRelease = () => { window.__readsAnswered = (window.__readsAnswered || 0) + 1; resolve(new Response(JSON.stringify(window.__asks), {headers:{'Content-Type':'application/json'}})); }) : (window.__readsAnswered = (window.__readsAnswered || 0) + 1, json(window.__asks));
                    const m = url.match(/^\\/api\\/board\\/team\\/asks\\/(\\d+)\\/close$/);
                    if (m && method === 'POST') { if(window.__refuse) return json({error:'Not allowed'},403); const body = JSON.parse(o.body); window.__calls.push({ id: Number(m[1]), body });
                        if (body.undo) { if (!window.__closed) window.__closed = []; const a = window.__closed.find(x => x.id === Number(m[1])); if (a) { window.__asks.push(a); window.__closed = window.__closed.filter(x => x !== a); } return json({ ok: true, reopened: true }); }
                        window.__holdRead = true; const a = window.__asks.find(x => x.id === Number(m[1])); window.__asks = window.__asks.filter(x => x !== a); (window.__closed = window.__closed || []).push(a); return json({ ok: true, closed_by: 'Operator' }); }
                    return orig(u, o); }; return true; })()`);
            await installGuard(ev);
            await ev(`window.switchNavTab('hub-inbox'); true`);
            await waitFor(`document.querySelectorAll('${T} .nl-row').length === 3`, at + 'three rows of Needs you', 10000);
            // since task #27128 a question row is one row like a file's: its Dismiss is in the row's hover at a mouse (one click) and in its ⋯ menu on a phone
            const ROWOF = { Lead: 'Which port', Docs: 'Which heading', Dev: 'delete the old table' }, rowOf = who => `[...document.querySelectorAll('${T} .nl-row')].find(x => x.textContent.includes(${JSON.stringify(ROWOF[who])}))`;
            const menuDismiss = `[...document.querySelectorAll('[role=menuitem]')].find(b => b.textContent.trim() === 'Dismiss' && b.getClientRects().length)`;
            const hoverDismiss = who => `[...((${rowOf(who)})?.querySelectorAll('.ir-hover button') || [])].find(b => b.textContent.trim() === 'Dismiss')`;
            const hasDismiss = async who => { if (!mobile && await ev(`!!${hoverDismiss(who)}`)) return true;
                await ev(`(${rowOf(who)}).querySelector('.ir-more').click(); true`); await ev(framesJs(2)); const has = await ev(`!!${menuDismiss}`); await ev(`(${rowOf(who)}).querySelector('.ir-more').click(); true`); await ev(framesJs(2)); return has; };
            const dismiss = async who => { if (!mobile && await ev(`!!${hoverDismiss(who)}`)) return ev(`${hoverDismiss(who)}.click(); true`);
                await ev(`(${rowOf(who)}).querySelector('.ir-more').click(); true`); await waitFor(`!!${menuDismiss}`, at + 'Dismiss in the ⋯ menu of ' + who, 4000); await ev(`${menuDismiss}.click(); true`); };
            const ignores = []; for (const who of ['Docs', 'Lead', 'Dev']) if (await hasDismiss(who)) ignores.push(who);
            check(JSON.stringify(ignores) === JSON.stringify(['Docs', 'Lead']), at + 'both asks have a Dismiss (in the row\'s hover or its ⋯ menu), the wait has none: ' + JSON.stringify(ignores));
            check(await ev(`[...document.querySelectorAll('${T} .nl-row.nl-question')].every(r => r.querySelectorAll('.nl-more-toggle').length <= 1)`), at + 'one ⋯ menu at most on a question row (the ledger'+"'"+'s own; Dismiss is a direct button besides)');
            await ev(`window.__goneAt = null; window.__gone = null; const observer = new MutationObserver(() => { if(!document.querySelector('${T} button[aria-label="Answer the question of Lead"]')) { window.__goneAt = performance.now(); window.__gone = { closes: window.__calls.length, reads: window.__readsAnswered || 0, held: !!window.__holdRead }; observer.disconnect(); } }); observer.observe(document.querySelector('${T}'), {childList:true,subtree:true}); document.querySelector('${T} .nl-row:has(button[aria-label="Answer the question of Lead"]) .ir-more').click(); true`);
            await waitFor(`!![...document.querySelectorAll('[role=menuitem]')].find(b => b.textContent.trim() === 'Dismiss' && b.getClientRects().length)`, at+'Dismiss menu');
            await ev(`window.__dismissAt = performance.now(); window.__readsAtDismiss = window.__readsAnswered || 0; [...document.querySelectorAll('[role=menuitem]')].find(b => b.textContent.trim() === 'Dismiss' && b.getClientRects().length).click(); true`);
            // The promise is an order, not a wall-clock budget (task #25499: '<100 ms' failed at 128-132 ms under cpu x4, where the lazy ask_ignore.js import alone is slow): the row leaves once the close
            // route confirmed, while the list read after it is still held, so no list read answered between the Dismiss and the row leaving. The held read is never released until this is checked.
            await waitFor(`window.__gone !== null`, at+'confirmed close leaves while the list read is held', 8000).catch(() => {});
            const gone = await ev(`window.__gone && { ...window.__gone, readsAtDismiss: window.__readsAtDismiss, ms: Math.round(window.__goneAt - window.__dismissAt) }`);
            check(!!gone && gone.closes === 1 && gone.held === true && gone.reads === gone.readsAtDismiss, at+'confirmed close removes the row before any list read answers (reconciliation held): '+JSON.stringify(gone));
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
            await ev(`window.__refuse = true; true`); await dismiss('Lead');
            await waitFor(`/Not allowed/.test(document.querySelector('${T}').textContent)`, at+'refusal is visible');
            check(await ev(`!!document.querySelector('${T} button[aria-label="Answer the question of Lead"]')`), at+'refused close keeps its row');
            await ev(`window.__refuse = false; window.__asks.push({...window.__asks.find(a=>a.id===41),id:43}); import((window.__coralStatic||'/static/')+'operator_asks.js').then(m=>m.refreshOperatorAsks(true)); true`);
            await waitFor(`import((window.__coralStatic||'/static/')+'operator_asks.js').then(m=>m.operatorAsks().some(a=>a.id===41 && a.duplicates.some(d=>d.id===43)))`, at+'duplicate sources are grouped');
            await dismiss('Lead');
            await waitFor(`window.__holdRead`,at+'duplicate primary close succeeds');
            await ev(`window.__holdRead = false; window.__readRelease?.(); true`);
            await waitFor(`!!document.querySelector('${T} button[aria-label="Answer the question of Lead"]')`,at+'other duplicate source remains');
            check(await ev(`!window.__calls.some(c=>c.id===43) && window.__asks.some(a=>a.id===43)`), at+'dismissing one source never closes the duplicate');

        }
    } finally { await client.close(); }
    if (failures.length) { console.error(failures.join('\n')); process.exit(1); }
    console.log('inbox_ask_ignore_browser: ok');
})().catch(e => { console.error(e); process.exit(1); });
