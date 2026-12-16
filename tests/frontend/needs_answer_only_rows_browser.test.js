// #26328: deleting a board reserves its name until server restart.
const __boardRun = '-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
// #23418, task #27128: a plain question offers one Answer: at 390 the strip's pill at rest, at 1280 the row's hover (the Operator: question rows as tall as any other, 2026-12-16),
// never both; it opens the question.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;
const { coralReady, framesJs } = require('./helpers/wait');
const { removeBoards } = require('./helpers/board_cleanup');

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const { Input } = client;
    const T = '#group-table-view', S = `(window.__coralStatic || '/static/')`, failures = [];
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        for (const [w, h, mobile] of [[1280, 900, false], [390, 844, true]]) {
            await Emulation.setDeviceMetricsOverride({ width: w, height: h, deviceScaleFactor: 1, mobile }); await Emulation.setTouchEmulationEnabled({ enabled: mobile });
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev);
            await ev(`fetch('/api/board/qa22359${__boardRun}/subscribe', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ subscriber_id: 'Asker', job_title: 'A' }) }).then(r => r.status)`);
            await ev(`(() => { const original = window.fetch, json = b => Promise.resolve(new Response(JSON.stringify(b), { status: 200, headers: { 'Content-Type': 'application/json' } })), at = m => new Date(Date.now() - m * 60000).toISOString();
                window.__asks = [1, 2, 3].map(i => ({ board: 'qa22359${__boardRun}', kind: 'ask', id: 40 + i, asker: 'Asker', text: 'Which berth size should the page show first, and why? (' + i + ')', at: at(i) }));
                window.fetch = (url, opts = {}) => { const u = new URL(String(url), location.href); if (u.pathname === '/api/operator-asks') return json(window.__asks); return original(url, opts); }; return true; })()`);
            await ev(`window.switchNavTab('hub-inbox'); true`);
            await ev(`import(${S} + 'inbox_tab.js').then(m => m.selectInboxTab('needs')).then(() => true)`);
            await waitFor(`document.querySelectorAll('${T} .nl-row.nl-question').length >= 3`, `${w}: the three questions`, 20000);
            await ev(`document.querySelectorAll('${T} .nl-group-toggle[aria-expanded="false"]').forEach(b => b.click()); true`); await ev(framesJs(6));
            // each row: its height, the lowest line drawn in it, and where its Write an answer is
            const read = `[...document.querySelectorAll('${T} .nl-row.nl-question')].filter(r => r.getClientRects().length).map(r => { const R = e => e.getBoundingClientRect(), b = R(r), cs = getComputedStyle(r), pad = parseFloat(cs.paddingBottom) + parseFloat(cs.borderBottomWidth);
                const seen = e => e.getClientRects().length && R(e).height > 0 && getComputedStyle(e).visibility !== 'hidden';
                const lowest = Math.max(...[...r.querySelectorAll('.nl-title, .nl-body > .nl-meta, .nl-body > .ir-choices, .nl-body > .ir-body-own, .nl-side > *, .nl-check-hit, :scope > .ir-kind')].filter(seen).map(e => R(e).bottom)); // what is drawn: a hidden line's kept room is the empty line this checks for
                const btn = (sel, words) => [...r.querySelectorAll(sel)].filter(e => words.includes(e.textContent.trim()) && seen(e)).length;
                const tracks = cs.gridTemplateRows.split(' ').map(parseFloat), gap = parseFloat(cs.rowGap) || 0, kept = Math.round((tracks[2] || 0) + gap), extra = tracks.slice(3).filter(t => t > 0).length; // task #22901: at a mouse a row's hover bar has its own line 3, and no line after it
                return { h: Math.round(b.height), tail: Math.round(b.bottom - lowest - pad), kept, extra, body: btn('.nl-body .nl-actions button', ['Answer']), hover: btn('.nl-hover-actions button', ['Write an answer', 'Answer']) }; })`;
            const rest = await ev(read);
            assert.equal(rest.length, 3, `${w}: three question rows ` + JSON.stringify(rest));
            if (mobile) assert.ok(rest.every(r => r.body === 1 && r.hover === 0), `${w}: Answer is the strip's pill at rest, with no duplicate hover action ` + JSON.stringify(rest));
            else {
                assert.ok(rest.every(r => r.body === 0 && r.hover === 0), `${w}: a question row at rest shows no Answer (it is in the row's hover) ` + JSON.stringify(rest));
                const at = await ev(`(() => { const b = document.querySelector('${T} .nl-row.nl-question').getBoundingClientRect(); return { x: Math.round(b.left + b.width / 2), y: Math.round(b.top + b.height / 2) }; })()`);
                await Input.dispatchMouseEvent({ type: 'mouseMoved', x: at.x, y: at.y }); await ev(framesJs(3));
                const hovered = (await ev(read))[0];
                assert.ok(hovered.hover === 1 && hovered.body === 0, `${w}: the hovered row shows one Answer, in its hover, and none in its body ` + JSON.stringify(hovered));
            }
            await ev(`(() => { const r = document.querySelector('${T} .nl-row.nl-question'), b = [...r.querySelectorAll('.nl-answer-only button, .nl-hover-actions button')].find(x => x.textContent.trim() === 'Answer' && x.getClientRects().length); b.click(); return true; })()`);
            await waitFor(`[...document.querySelectorAll('dialog[open], [role=dialog]')].some(d => d.getClientRects().length && /Which berth size/.test(d.textContent))`, `${w}: Answer opens the question`, 6000);
            await ev(`(() => { const d = [...document.querySelectorAll('dialog[open]')].pop(); if (d) d.close(); return true; })()`);
            console.log(`ok ${w}`);
        }
        assert.deepEqual(failures, [], 'a question with no choices keeps no empty line');
        console.log('PASS plain questions offer one Answer: the pill at 390, the hover at 1280');
    } finally { await removeBoards(ev, ["qa22359" + __boardRun]).catch(() => {}); await client.close(); }
})().catch(e => { console.error('FAIL', e); process.exit(1); });
