// A question's rows in Needs you are plain-text previews, so the Markdown the asker wrote is shown as its words (#12152): "**nothing**" reads "nothing", a list item loses its dash, a link is its text, code its text. The
// row's one title line, at 1280 and 390 px. Task #27128 (the Operator 2026-12-16: question rows as tall as any other): the row is the question's first words on one line, and the whole question
// is in the question the row opens; the dialog still renders the Markdown (ask_item_browser). The route is stubbed (as in operator_asks_browser).
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;
const { coralReady } = require('./helpers/wait');

const OPERATOR_TEXT = '@Operator TEST ITEM, safe to answer any way: this is a test request so you can reproduce the disappearing-inbox issue.\n\nAnswering or approving it **changes nothing** on the team. Please note what else, if anything, disappears from your Inbox when you answer it:\n\n- the row in Needs you\n- the badge\n\nDetails: [the board](https://example.com/board).';
(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const S = `(window.__coralStatic || '/static/')`;
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        for (const [w, h, mobile] of [[1280, 800, false], [390, 844, true]]) {
            await Emulation.setDeviceMetricsOverride({ width: w, height: h, deviceScaleFactor: 1, mobile }); await Emulation.setTouchEmulationEnabled({ enabled: mobile });
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install();
            await coralReady(ev);
            const at = `${w}: `;
            // the server's list, and the posts the page makes
            await ev(`(() => { window.__asks = [{ board: 'coral-hub', board_label: 'coral-hub', kind: 'ask', id: 41, asker: 'Orchestrator', text: ${JSON.stringify(OPERATOR_TEXT)}, at: new Date(Date.now() - 7 * 60000).toISOString() }, { board: 'team', board_label: 'Sprout', kind: 'ask', id: 42, asker: 'Dev', text: '@Operator may I delete the old table?', at: new Date(Date.now() - 3600000).toISOString() }];
                window.__posts = []; window.__failPost = false; const orig = window.fetch.bind(window);
                window.fetch = (u, o) => { const url = String(u); const json = (b, status = 200) => Promise.resolve(new Response(JSON.stringify(b), { status, headers: { 'Content-Type': 'application/json' } }));
                    if (url === '/api/operator-asks') return json(window.__asks);
                    if (/^\\/api\\/board\\/[^/]+\\/messages$/.test(url) && o && o.method === 'POST') { const body = JSON.parse(o.body); window.__posts.push({ url, body }); if (window.__failPost) return json({ error: 'too many messages; retry in 20s' }, 429);
                        window.__asks = window.__asks.filter(a => !(body.content.startsWith('@' + a.asker + ' ') && (a.kind === 'wait' || body.reply_to === a.id))); return json({ id: 99 }); }
                    return orig(u, o); }; return true; })()`);
            await ev(`window.switchNavTab('hub-inbox'); true`);
            await waitFor(`document.querySelectorAll('#group-table-view .nl-row').length === 2`, at + 'two rows of Needs you', 10000);
            const rows = await ev(`[...document.querySelectorAll('#group-table-view .nl-row')].map(r => ({ name: (r.querySelector('.nl-title') || {}).textContent || '', sub: (r.querySelector('.nl-question-box') || {}).textContent || '', all: r.textContent }))`);
            const lead = rows.find(r => /Orchestrator/.test(r.all));
            assert.ok(lead, at + 'the question is a row: ' + JSON.stringify(rows.map(r => r.name)));
            assert.ok(!/\*\*|\]\(|^\s*-\s|`/.test(lead.name + ' ' + lead.sub), at + 'no Markdown marks on the row (' + JSON.stringify(lead.name.slice(0, 60)) + ' / ' + JSON.stringify(lead.sub.slice(0, 120)) + ')');
            assert.equal(lead.sub, '', at + 'the row has no question box: its words past the first line are in the opened question');
            const titleLines = await ev(`(() => { const r = [...document.querySelectorAll('#group-table-view .nl-row')].find(r => /Orchestrator/.test(r.textContent)), t = r.querySelector('.nl-title'); return (t => { const tops = [], w = document.createTreeWalker(t, NodeFilter.SHOW_TEXT); for (let n = w.nextNode(); n; n = w.nextNode()) { const r = document.createRange(); r.selectNodeContents(n); for (const x of r.getClientRects()) if (x.width > 1) tops.push(x.top); } tops.sort((a, b) => a - b); return tops.filter((v, i) => i === 0 || v - tops[i - 1] > 6).length; })(r.querySelector('.ir-name') || t); })()`); // its text's lines (the title box at 390 holds 44 px of tap padding)
            assert.equal(titleLines, 1, at + 'the question row is one title line');
            await ev(`(() => { const r = [...document.querySelectorAll('#group-table-view .nl-row')].find(r => /Orchestrator/.test(r.textContent)); [...r.querySelectorAll('.nl-answer-only button, .nl-hover-actions button')].find(b => b.textContent.trim() === 'Answer').click(); return true; })()`);
            await waitFor(`!!document.querySelector('dialog.inbox-ask-dialog[open] .inbox-ask-text')`, at + 'the opened question', 8000);
            const opened = await ev(`document.querySelector('dialog.inbox-ask-dialog[open] .inbox-ask-text').textContent`);
            assert.ok(/TEST ITEM/.test(lead.name + ' ' + opened) && /changes nothing/.test(opened) && /the badge/.test(opened), at + 'the opened question says the whole question, its words and all (#14574): ' + opened.slice(0, 200));
            await ev(`document.querySelector('dialog.inbox-ask-dialog[open]')?.close(); true`);
        }
        // a row's preview is bounded (Hermes Agent Investigation's review of #12152): adversarial Markdown marks in 20 KB of text used to take 250 ms a row; the text is cut to 500 characters before the marks are dropped
        const timing = await ev(`(async () => { const m = await import(${S} + 'operator_asks.js'); const text = '**a _b \\u0060c [d](e ~~f '.repeat(1000).slice(0, 20000); const a = { board: 't', kind: 'ask', id: 1, asker: 'x', text }; const t0 = performance.now(); const line = m.askLine(a), plain = m.askFull(a); const ms = performance.now() - t0; return { len: text.length, ms, line: line.length, plain: plain.length }; })()`);
        assert.ok(timing.len === 20000 && timing.ms < 10 && timing.plain <= 500, 'a 20 KB hostile question previews in under 10 ms (it took ' + timing.ms.toFixed(1) + ' ms): ' + JSON.stringify(timing));
    } finally { await client.close(); }
    console.log('needs_ask_preview_browser: ok');
})().catch(e => { console.error(e); process.exit(1); });
