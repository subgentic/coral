// A Needs you question with no choices keeps no empty line (task #22359, walk D: each kept ~70 px under its meta line for a Write an answer shown only on hover, so 30 rows ran ~3900 px).
// Since task #22901 (the Operator: "adding the extra line always") every row of words at a mouse keeps the hover bar's line 3: under the asker line only that one line is allowed, and no 4th line (an empty one above the bar was task #22995).
// At 1280 its Write an answer is a hover control at the right, beside Dismiss: the row is as tall as its lines, a hover moves nothing, and the button opens the question. At 390 the
// button is in the row, as before, and no hover copy shows. Drives Chrome over CDP through agent_view_harness.js.
// On the shared row library (task #22474, mock v4 "Plain question (no preset choices): Desktop puts Write an answer in Hover Bar (0 dead gap); Phone shows it inline"):
// the hover word is Answer (mock v4: "Plain: Answer Dismiss ⋯"), named for the question it answers; the lowest drawn line is read from the library's slots (.ir-kind, .ir-choices).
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
            await ev(`fetch('/api/board/qa22359/subscribe', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ subscriber_id: 'Asker', job_title: 'A' }) }).then(r => r.status)`);
            await ev(`(() => { const original = window.fetch, json = b => Promise.resolve(new Response(JSON.stringify(b), { status: 200, headers: { 'Content-Type': 'application/json' } })), at = m => new Date(Date.now() - m * 60000).toISOString();
                window.__asks = [1, 2, 3].map(i => ({ board: 'qa22359', kind: 'ask', id: 40 + i, asker: 'Asker', text: 'Which berth size should the page show first, and why? (' + i + ')', at: at(i) }));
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
                return { h: Math.round(b.height), tail: Math.round(b.bottom - lowest - pad), kept, extra, body: btn('.nl-body .nl-actions button', ['Write an answer']), hover: btn('.nl-hover-actions button', ['Write an answer', 'Answer']) }; })`;
            const rest = await ev(read);
            assert.equal(rest.length, 3, `${w}: three question rows ` + JSON.stringify(rest));
            if (!mobile) {
                if (!rest.every(r => r.tail >= -1 && r.tail <= r.kept + 2 && r.extra === 0 && r.body === 0 && r.hover === 0)) failures.push('1280: at rest a question with no choices is as tall as its lines plus the row\'s fixed hover line (task #22901), no empty line for a hidden button ' + JSON.stringify(rest)); // collected, so 390 is still checked
                const p = await ev(`(() => { const b = document.querySelectorAll('${T} .nl-row.nl-question')[1].getBoundingClientRect(); return { x: Math.round(b.left + b.width / 3), y: Math.round(b.top + 12) }; })()`);
                await Input.dispatchMouseEvent({ type: 'mouseMoved', x: p.x, y: p.y }); await ev(framesJs(12));
                const hov = await ev(read);
                assert.deepEqual(hov.map(r => r.h), rest.map(r => r.h), '1280: a hover moves nothing ' + JSON.stringify([rest, hov]));
                assert.equal(hov[1].hover, 1, '1280: hovered, Answer (Write an answer) is a control at the right ' + JSON.stringify(hov));
                const side = await ev(`(() => { const r = document.querySelectorAll('${T} .nl-row.nl-question')[1]; return [...r.querySelectorAll('.nl-hover-actions button')].map(b => [b.textContent.trim(), b.title || b.getAttribute('aria-label') || '']); })()`);
                assert.deepEqual(side.slice(0, 2).map(x => x[0]), ['Answer', '⋯'], '1280: Answer beside More (#22946) ' + JSON.stringify(side));
                await ev(`document.querySelectorAll('${T} .nl-row.nl-question')[1].querySelector('.ir-more').click();true`);
                await waitFor(`document.querySelectorAll('${T} .nl-row.nl-question')[1].querySelector('.ir-more').getAttribute('aria-expanded')==='true'`,'1280: question More opens');
                assert.ok(await ev(`[...document.querySelectorAll('${T} .nl-row.nl-question')[1].querySelectorAll('[role=menuitem]')].some(b=>b.textContent.trim()==='Dismiss')`),'1280: More retains Dismiss');
                await ev(`document.querySelectorAll('${T} .nl-row.nl-question')[1].querySelector('.ir-more').click();true`);
                assert.match(side[0][1], /answer/i, '1280: the Answer control names what it does (Answer the question of its asker) ' + JSON.stringify(side));
                await ev(`[...document.querySelectorAll('${T} .nl-row.nl-question')[1].querySelectorAll('.nl-hover-actions button')].find(b => b.textContent.trim() === 'Answer').click(); true`);
                await waitFor(`[...document.querySelectorAll('dialog[open], [role=dialog]')].some(d => d.getClientRects().length && /Which berth size/.test(d.textContent))`, '1280: Write an answer opens the question', 6000);
                await ev(`(() => { const d = [...document.querySelectorAll('dialog[open]')].pop(); if (d) d.close(); return true; })()`);
                await Input.dispatchMouseEvent({ type: 'mouseMoved', x: 1, y: h - 1 });
            } else {
                assert.ok(rest.every(r => r.body === 1 && r.hover === 0), '390: the button is in the row, and no hover copy shows ' + JSON.stringify(rest));
            }
            console.log(`ok ${w}`);
        }
        assert.deepEqual(failures, [], 'a question with no choices keeps no empty line');
        console.log('PASS a question with no choices keeps no empty line; its Write an answer is a hover control at 1280, in the row at 390');
    } finally { await removeBoards(ev, ['qa22359']).catch(() => {}); await client.close(); }
})().catch(e => { console.error('FAIL', e); process.exit(1); });
