// #16659 (the Operator, on the Hub's card): a numbered multi-line board ask keeps one step to a line, at 1280 and 390 px. Task #27128 (the Operator 2026-12-16: question rows as tall as
// any other): the Needs you row is the first line only, one title line; the steps are in the question it opens, one to a line. Text only.
// The Operator's questions are the stubbed /api/operator-asks route (as in needs_long_question_browser). SHOT_DIR=<dir> saves a shot of each width.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;
const { coralReady } = require('./helpers/wait');
const ASK = ['@Operator Please do these in order:', '1. Open Settings', '2. Click Save', '', '3. Reply done'].join(String.fromCharCode(10));

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const problems = [];
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        for (const [w, h, mobile] of [[1280, 900, false], [390, 844, true]]) {
            const at = `${w}: `;
            await Emulation.setDeviceMetricsOverride({ width: w, height: h, deviceScaleFactor: 1, mobile }); await Emulation.setTouchEmulationEnabled({ enabled: mobile });
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev);
            await ev(`localStorage.removeItem('coral.inbox.tab'); (() => { window.__asks = [{ board: 'reading', board_label: 'Reading List', kind: 'ask', id: 61, asker: 'Orchestrator', text: ${JSON.stringify(ASK)}, at: new Date(Date.now() - 240000).toISOString() }];
                const orig = window.fetch.bind(window); window.fetch = (u, o) => String(u) === '/api/operator-asks' ? Promise.resolve(new Response(JSON.stringify(window.__asks), { status: 200, headers: { 'Content-Type': 'application/json' } })) : orig(u, o); return true; })()`);
            await ev(`import((window.__coralStatic || '/static/') + 'operator_asks.js').then(m => m.refreshOperatorAsks(true)).then(() => true)`);
            if (mobile) {
                await ev(`document.getElementById('nav-select').click(); true`);
                await waitFor(`!!document.querySelector('#nav-more-menu [data-arg="hub-inbox"]')`, at + 'Inbox in the view dropdown', 5000);
                await ev(`document.querySelector('#nav-more-menu [data-arg="hub-inbox"]').click(); true`);
                await waitFor(`!!document.querySelector('#mobile-inbox-list .sidebar-pane')`, at + 'the phone list', 8000);
            } else await ev(`document.getElementById('nav-tab-hub-inbox').click(); true`);
            await ev(`import((window.__coralStatic || '/static/') + 'inbox_tab.js').then(m => m.selectInboxTab('needs')).then(() => true)`);
            await waitFor(`!!document.querySelector('#group-table-view .nl-row.nl-question')`, at + 'the ask row', 10000);
            const row = await ev(`(() => { const r = document.querySelector('#group-table-view .nl-row.nl-question'), t = r.querySelector('.nl-title');
                return { title: t.textContent.trim(), titleLines: (t => { const tops = [], w = document.createTreeWalker(t, NodeFilter.SHOW_TEXT); for (let n = w.nextNode(); n; n = w.nextNode()) { const r = document.createRange(); r.selectNodeContents(n); for (const x of r.getClientRects()) if (x.width > 1) tops.push(x.top); } tops.sort((a, b) => a - b); return tops.filter((v, i) => i === 0 || v - tops[i - 1] > 6).length; })(r.querySelector('.ir-name') || t), box: !!r.querySelector('.nl-question-box') }; })()`); // its text's lines (the title box at 390 holds 44 px of tap padding)
            if (row.title !== 'Please do these in order:' || row.titleLines !== 1 || row.box) problems.push(at + 'the row is the first line only, one title line, no question box: ' + JSON.stringify(row));
            await ev(`(() => { const r = document.querySelector('#group-table-view .nl-row.nl-question'); [...r.querySelectorAll('.nl-answer-only button, .nl-hover-actions button')].find(b => b.textContent.trim() === 'Answer').click(); return true; })()`);
            await waitFor(`!!document.querySelector('dialog.inbox-ask-dialog[open] .inbox-ask-text')`, at + 'the opened question', 8000);
            const s = await ev(`(() => { const n = document.querySelector('dialog.inbox-ask-dialog[open] .inbox-ask-text');
                const r = document.createRange(); r.selectNodeContents(n); const tops = new Set([...r.getClientRects()].filter(x => x.width > 2).map(x => Math.round(x.top)));
                return { text: n.innerText.split(String.fromCharCode(10)).map(l => l.trim()).filter(Boolean), lines: tops.size }; })()`);
            const steps = ['Open Settings', 'Click Save', 'Reply done'], at3 = steps.map(st => s.text.findIndex(l => l.endsWith(st)));
            if (at3.some(i => i < 0) || !(at3[0] < at3[1] && at3[1] < at3[2])) problems.push(at + 'the opened question has the three steps, each on its own line, in order: ' + JSON.stringify(s));
            if (s.lines < 3) problems.push(at + 'three separate step lines in the opened question, got ' + s.lines + ' ' + JSON.stringify(s));
            if (process.env.SHOT_DIR) { fs.mkdirSync(process.env.SHOT_DIR, { recursive: true }); fs.writeFileSync(`${process.env.SHOT_DIR}/ask-lines-${w}.png`, Buffer.from((await Page.captureScreenshot({ format: 'png' })).data, 'base64')); }
            await ev(`document.querySelector('dialog.inbox-ask-dialog[open]')?.close(); true`);
        }
    } finally { await client.close(); }
    assert.deepEqual(problems, [], 'a numbered ask in Needs you:\n  ' + problems.join('\n  '));
    console.log('PASS a numbered ask keeps one step to a line');
})().catch(e => { console.error(e); process.exit(1); });
