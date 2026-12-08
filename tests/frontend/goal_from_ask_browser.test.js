// The goal an ask started says "From the ask linear ENG-812, playbook feature. Rules: ..." with Open the ask (task #24794, the approved mock's option A). A real team and goal; the goal's read
// says an ask made it (created_by intake:linear, what POST /api/intake writes) and the asks read is stubbed. The goals list's own copy of the goal does not carry that, and its update must not take the
// line away (the build first drew no line at all for this reason). 1280 and 390.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const { removeBoards } = require('./helpers/board_cleanup');
const BASE = require('./test_base').BASE;
const { coralReady } = require('./helpers/wait');
const B = 'from-ask-' + Date.now().toString(36);
const ASK = { id: 'in-0123456789ab', source: 'linear', ext_id: 'ENG-812', title: 'Export <img src=x onerror="window.__pwn=1"> invoices', link: 'javascript:alert(1)', labels: [], playbook: 'feature', status: 'running', warnings: 1, refused: 0, overrides: 1, tasks_done: 1, tasks_total: 3 };

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const api = (m, p, body) => ev(`fetch(${JSON.stringify(p)}, { method: ${JSON.stringify(m)}, headers: { 'Content-Type': 'application/json' }, body: ${body ? JSON.stringify(JSON.stringify(body)) : 'undefined'} }).then(async r => ({ status: r.status, body: await r.json().catch(() => null) }))`);
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev);
        assert.ok((await api('POST', `/api/board/${B}/subscribe`, { subscriber_id: 'orch', job_title: 'Orchestrator', session_name: 'orch-s' })).status < 300);
        const g = await api('POST', `/api/board/${B}/goals`, { subscriber_id: 'Operator', title: 'Export invoices as CSV', outcome: 'o', done_when: 'd' }); assert.equal(g.status, 201, JSON.stringify(g));
        const id = g.body.id;
        await Page.addScriptToEvaluateOnNewDocument({ source: `(() => { const real = window.fetch; window.__asks = [];
            window.fetch = async (u, o) => { const s = String(u);
                if (/\\/api\\/intakes\\?/.test(s)) { window.__asks.push(s); return new Response(JSON.stringify({ ok: true, asks: [${JSON.stringify(ASK)}] }), { status: 200, headers: { 'Content-Type': 'application/json' } }); }
                const r = await real(u, o);
                const one = new RegExp('/api/board/${B}/goals/${id}(\\\\?|$)').test(s), list = new RegExp('/api/board/${B}/goals(\\\\?|$)').test(s);
                if (!one && !list) return r;
                const j = await r.json(), rows = one ? [j.goal || j] : Array.isArray(j) ? j : j.goals || [];
                for (const g of rows) if (g.id === ${id}) g.created_by = 'intake:linear'; // the goal's read and the list's copy both say an ask made it, as POST /api/intake writes
                return new Response(JSON.stringify(j), { status: r.status, headers: { 'Content-Type': 'application/json' } }); }; })();` });
        for (const [w, h, mobile] of [[1280, 900, false], [390, 844, true]]) {
            const at = `${w}px: `;
            await Emulation.setDeviceMetricsOverride({ width: w, height: h, deviceScaleFactor: 1, mobile }); await Emulation.setTouchEmulationEnabled({ enabled: mobile });
            await Page.navigate({ url: `${BASE}/team/${B}/goals/${id}` }); await Page.loadEventFired(); await install(); await coralReady(ev);
            await waitFor(`!!document.querySelector('.goals-detail-title') && document.querySelector('.goals-detail-title').getClientRects().length > 0`, at + 'the goal page', 15000);
            await waitFor(`!!document.querySelector('.goal-ask-line:not([hidden])')`, at + 'the From the ask line', 8000);
            // Await the list loader itself: the response entry precedes its update of the open goal.
            await ev(`import((window.__coralStatic || '/static/') + 'goals_view.js').then(m => m.loadGoals()).then(() => true)`);
            await waitFor(`!!document.querySelector('.goal-ask-line:not([hidden])')`, at + 'the ask line after the goals list update', 8000);
            const line = await ev(`document.querySelector('.goal-ask-line:not([hidden])')?.textContent || ''`);
            assert.match(line, /From the ask linear ENG-812, playbook feature\. Rules: 1 warning, 1 override\./, at + 'the ask, the playbook and the rule counts, still there after the list updates: ' + line);
            assert.match(line, /Open the ask/, at + 'a way to the ask');
            assert.equal(await ev(`document.querySelectorAll('.goal-ask-line a').length`), 0, at + 'a javascript: link is drawn as words, not a link');
            assert.equal(await ev(`window.__pwn`), undefined, at + 'nothing ran');
            assert.ok((await ev(`window.__asks`)).every(s => s.includes(`board=${B}`) && s.includes(`goal=${id}`)), at + 'the line asks for this team and goal');
            await ev(`document.querySelector('.goal-ask-open').click(); true`);
            await waitFor(`location.pathname === '/automations/asks/${ASK.id}'`, at + 'Open the ask goes to its page', 5000);
        }
        console.log('PASS');
    } finally { try { await removeBoards(ev, [B]); } catch (e) {} try { await client.close(); } catch (e) {} }
})().catch(e => { console.error(e); process.exit(1); });
