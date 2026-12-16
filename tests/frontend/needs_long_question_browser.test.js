// Task #27128 (the Operator, 2026-12-16: 'Keep them the same size as any other row'): a question to the Operator is one row as tall as any other, one title line and no question box, its words whole
// (also one longer than 500 characters) in the question its Answer opens; the question-box width checks below are retired with the box. Before: needs you showed a question in full (#14574, Beta run 3): a long question to the Operator and a waiting agent's long question wrap in their rows (nothing cut to a line or two) so an inbox-only person reads them without opening them, a question longer than the former preview stays whole,
// and the rows' answer buttons stay inside their own row, no row over the next, at 1280 and 390 px. In the approved list (#22094) a row is article.nl-row: a question to the Operator is its title (.nl-title, its first line) and the rest of its
// words in its question box (.nl-question-box), without the "@Operator" the list drops; a waiting agent's Wants-to-know question has its full wrapping title and body. (Retired: "a question longer than the preview (500
// characters) ends in an ellipsis": removed by design, the approved list shows the whole question in its box, checked here for a question twice that long.) Derived from inbox_answer_browser (its agent, chat reply and answer stubs); the Operator's questions are the stubbed /api/operator-asks route.
// (derived from) Answering from the Inbox (#10400, Beta tester #10394): a Needs you row for an agent that asks a question carries the card's own choices as buttons; one press sends the answer through the chat card's route
// (POST .../answer-prompt, with the number and the label), the row says Answered and goes when the agent stops waiting, and the agent is not opened. A question with a multi-select has no buttons. Keyboard (Tab, Enter)
// and a 44 px target at 390. 1280 and 390 px, isolated dev server; the agents are mocked, the chat reply and the answer are stubbed.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;
const { coralReady } = require('./helpers/wait');

const PLAN = 'Plan for the Reading List app (task #1) — OK to proceed? 1) Scope: a single-page app that lists books, lets me mark one as read and keeps my notes. 2) Stack: plain HTML, CSS and JavaScript, no build step, data in localStorage. 3) Screens: the list, a book page, an add form. 4) Done when: I can add a book, mark it read and see it after a reload.';
(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const shot = require('./helpers/browser_shot')(Page);
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD }); await Emulation.setFocusEmulationEnabled({ enabled: true });
        for (const [w, h, mobile] of [[1280, 900, false], [1680, 1000, false], [390, 844, true]]) {
            await Emulation.setDeviceMetricsOverride({ width: w, height: h, deviceScaleFactor: 1, mobile }); await Emulation.setTouchEmulationEnabled({ enabled: mobile });
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install();
            await coralReady(ev);
            await ev(`localStorage.removeItem('coral.inbox.tab'); window.__answers = []; window.__multi = false;
                const real = window.fetch; window.fetch = (u, o = {}) => { const url = String(u), m = (o.method || 'GET').toUpperCase();
                    if (m === 'POST' && /\\/answer-prompt$/.test(url)) { window.__answers.push(JSON.parse(o.body)); return Promise.resolve(new Response(JSON.stringify({ ok: true }), { headers: { 'content-type': 'application/json' } })); }
                    if (m === 'GET' && /\\/api\\/sessions\\/live\\/[^/]+\\/chat\\?/.test(url)) return Promise.resolve(new Response(JSON.stringify({ messages: [], total: 0, prompt_options: { question: ${JSON.stringify(PLAN)}, ask_id: 'ask-1', multi: window.__multi, options: [{ n: 1, label: 'Yes', action: 'select' }, { n: 2, label: 'No', action: 'select' }] } }), { headers: { 'content-type': 'application/json' } }));
                    return real(u, o); };
                const entry = window.__m.entry.bind(window.__m); window.__waiting = true; window.__m.entry = a => ({ ...entry(a), board_job_title: 'QA Engineer', waiting_for_input: window.__waiting, waiting_kind: 'permission', waiting_summary: 'Wants to know: ' + ${JSON.stringify(PLAN)} });
                window.__m.add('qa', 'A', 4, { sleeping: false, board_project: 'team-a', session_id: 'qa-id' }); window.__m.add('dev', 'B', 5, { sleeping: false, board_project: 'team-a', session_id: 'dev-id' }); true`);
            await waitFor(`(window.__qaState && window.__qaState.liveSessions || []).length === 2`, `${w}: the agent`, 8000);
            await ev(`window.__qaState.liveSessions = window.__qaState.liveSessions.map(s => ({ ...s, ...window.__m.entry(window.__m.agents[s.session_id]) })); import((window.__coralStatic || '/static/') + 'inbox_tab.js').then(m => m.updateInboxTab()); true`);
            await ev(`(() => { const at = n => new Date(Date.now() - n * 60000).toISOString(); window.__asks = [
                { board: 'reading', board_label: 'Reading List', kind: 'ask', id: 51, asker: 'Orchestrator', text: '@Operator ' + ${JSON.stringify(PLAN)}, at: at(4) },
                { board: 'reading', board_label: 'Reading List', kind: 'ask', id: 52, asker: 'Designer', text: '@Operator ' + ${JSON.stringify(PLAN.repeat(2))}, at: at(6) },
                { board: 'reading', board_label: 'Reading List', kind: 'ask', id: 53, asker: 'Dev', text: '@Operator May I delete the old books table and start again?', at: at(9) }];
                const orig = window.fetch.bind(window); window.fetch = (u, o) => String(u) === '/api/operator-asks' ? Promise.resolve(new Response(JSON.stringify(window.__asks), { status: 200, headers: { 'Content-Type': 'application/json' } })) : orig(u, o); return true; })()`);
            await ev(`import((window.__coralStatic || '/static/') + 'operator_asks.js').then(m => m.refreshOperatorAsks(true)).then(() => true)`);
            await waitFor(`document.getElementById('nav-tab-hub-inbox-badge').textContent === '5'`, `${w}: waiting badge`, 8000);
            if (mobile) {
                await ev(`document.getElementById('nav-select').click(); true`);
                await waitFor(`!!document.querySelector('#nav-more-menu [data-arg="hub-inbox"]')`, '390: Inbox in the view dropdown', 5000);
                await ev(`document.querySelector('#nav-more-menu [data-arg="hub-inbox"]').click(); true`);
                await waitFor(`!!document.querySelector('#mobile-inbox-list .sidebar-pane')`, '390: the phone list of the Inbox', 8000);
            } else await ev(`document.getElementById('nav-tab-hub-inbox').click(); true`);
            await ev(`import((window.__coralStatic || '/static/') + 'inbox_tab.js').then(m => m.selectInboxTab('needs')).then(() => true)`);
            try { await waitFor(`document.getElementById('group-table-view').dataset.group === 'hub-inbox:needs' && document.querySelectorAll('#group-table-view .nl-row .inbox-answer').length === 4`, `${w}: the rows' four choices`, 10000); } catch (e) { await shot(`inbox-answer-fail-${w}`); throw new Error(e.message + ' ' + await ev(`JSON.stringify([document.getElementById('group-table-view').dataset.group, document.getElementById('group-table-view').innerText.slice(0, 200), document.querySelectorAll('.inbox-answer').length])`)); }
            await waitFor(`(() => { const b = document.querySelector('#group-table-view .inbox-answer'); if (!b) return false; if (window.__seen !== b) { window.__seen = b; window.__seenAt = performance.now(); return false; } return performance.now() - window.__seenAt > 500; })()`, `${w}: the table has settled (the same choice for half a second)`, 8000);
            const ROWS = `[...document.querySelectorAll('#group-table-view .nl-row')].filter(n => n.getClientRects().length)`;
            await waitFor(`${ROWS}.length === 5`, `${w}: five rows (two agents, three questions)`, 8000);
            await waitFor(`(() => { const t = document.querySelector('#group-table-view .needs-ledger'); if (!t) return false; const k = t.innerText.length + ':' + t.getBoundingClientRect().height; if (window.__nlq !== k) { window.__nlq = k; window.__nlqAt = performance.now(); return false; } return performance.now() - window.__nlqAt > 500; })()`, `${w}: the rows have settled`, 8000);
            await shot(`needs-long-question-${w}`);
            await ev(`${ROWS}.at(-1).scrollIntoView({ block: 'end', behavior: 'instant' }); true`); await shot(`needs-long-question-agents-${w}`);
            await ev(`${ROWS}[0].scrollIntoView({ block: 'start', behavior: 'instant' }); true`);
            const rows = await ev(`(() => { const tr = ${ROWS}; const r = e => { const b = e.getBoundingClientRect(); return { top: b.top, bottom: b.bottom, left: b.left, right: b.right }; };
                return tr.map((row, i) => { const own = r(row), next = tr[i + 1] && r(tr[i + 1]); const box = row.querySelector('.nl-question-box'), title = row.querySelector('.nl-title'), q = box || row.querySelector('.nl-command') || title; const textEnd = e => { const w = document.createTreeWalker(e, NodeFilter.SHOW_TEXT); let n, b = 0; while ((n = w.nextNode())) { if (!n.textContent.trim()) continue; const g = document.createRange(); g.selectNodeContents(n); b = Math.max(b, g.getBoundingClientRect().bottom); } return b; }; /* the last word's own box: a link's 44 px tap area (negative margin) makes scrollHeight longer than the words */ const cut = q ? textEnd(q) > q.getBoundingClientRect().bottom + 1 || q.scrollWidth > q.clientWidth + 1 || getComputedStyle(q).textOverflow === 'ellipsis' && q.scrollWidth > q.clientWidth : null;
                    const lines = q ? Math.round(q.getBoundingClientRect().height / parseFloat(getComputedStyle(q).lineHeight || 18)) : 0;
                    const btns = [...row.querySelectorAll('.btn')].filter(b => b.getClientRects().length).map(b => r(b)); const outsideEls = [...row.querySelectorAll('.btn')].filter(b => b.getClientRects().length).filter(b => { const x = b.getBoundingClientRect(); if (x.left < -1) return false; /* a phone row's swipe actions wait past the screen's left edge by design */ return x.bottom > own.bottom + 1 || x.top < own.top - 1 || x.right > innerWidth + 1; }); const outside = outsideEls.length; const what = outsideEls.map(b => b.className + '@' + Math.round(b.getBoundingClientRect().left) + ',' + Math.round(b.getBoundingClientRect().top - own.top) + ' in ' + (b.parentElement && b.parentElement.className)); const dbg = q ? q.className + ':' + getComputedStyle(q).overflow + ':' + getComputedStyle(q).textOverflow : ''; const h = q ? Math.round(q.getBoundingClientRect().height) : 0, ws = q ? getComputedStyle(q).whiteSpace : '';
                    return { rowH: Math.round(own.bottom - own.top), box: !!box, textLines: q ? new Set([...(() => { const g = document.createRange(); g.selectNodeContents(q.querySelector('.ir-name') || q); return g.getClientRects(); })()].filter(x => x.width > 0 && x.height > 0).map(x => Math.round(x.top))).size : 0, text: (box ? title.textContent + ' ' + box.textContent : q ? q.textContent : '').replace(/\\s+/g, ' ').trim(), cut: cut || (box && title ? title.scrollWidth > title.clientWidth + 1 || /\u2026$/.test(title.textContent) : false), lines, h, ws, what, buttons: btns.length, outside, overlapsNext: !!next && own.bottom > next.top + 1 }; }); })()`);
            console.log(`${w}: rows ` + JSON.stringify(rows.map(x => ({ t: x.text.slice(0, 30), end: x.text.slice(-18), cut: x.cut, lines: x.lines, buttons: x.buttons, outside: x.outside, what: x.what, dbg: x.dbg, h: x.h, ws: x.ws, overlapsNext: x.overlapsNext }))));
            // a question to the Operator is one row as tall as any other (task #27128): one title line, no question box on the row; its words are whole in the question its Answer opens
            const agents = rows.filter(x => /^Wants to know/.test(x.text)), asks = rows.filter(x => !/^Wants to know/.test(x.text)), short = asks.find(x => /^May I delete/.test(x.text));
            assert.equal(agents.filter(x => /Plan for the Reading List/.test(x.text)).length, 2, `${w}: the two waiting agents carry the plan: ` + JSON.stringify(rows.map(x => x.text.slice(0, 40))));
            assert.ok(asks.length === 3 && !!short && asks.every(x => !x.box && x.textLines === 1 && Math.abs(x.rowH - short.rowH) <= 1), `${w}: each question to the Operator is one title line, as tall as the short one, no question box on its row: ` + JSON.stringify(asks.map(x => ({ t: x.text.slice(0, 20), box: x.box, lines: x.textLines, h: x.rowH }))));
            if (mobile) assert.equal(agents.filter(x => /after a reload\.$/.test(x.text)).length, 2, `${w}: each waiting agent's question is whole on a phone (a wide row keeps one line a row, its tip has the words)`);
            assert.ok(agents.every(x => x.cut !== true || !mobile), `${w}: no waiting agent's question is cut to a line or two on a phone: ` + JSON.stringify(agents.map(x => ({ cut: x.cut, lines: x.lines }))));
            if (mobile) assert.ok(agents.every(x => x.textLines === 1), `${w}: a waiting agent's question is one title line too, as tall as any other row (task #27128; its words are in the row's text and its tip): ` + JSON.stringify(agents.map(x => x.textLines)));
            assert.ok(rows.every(x => x.outside === 0), `${w}: the answer buttons stay inside their row: ` + JSON.stringify(rows.map(x => x.outside)));
            assert.ok(rows.every(x => !x.overlapsNext), `${w}: no row runs over the next: ` + JSON.stringify(rows.map(x => x.overlapsNext)));
            const DLG = `document.querySelector('dialog.inbox-ask-dialog[open]')`;
            for (const [asker, twice] of [['Orchestrator', false], ['Designer', true]]) {
                await ev(`(() => { const answer = r => r.querySelector('button[aria-label^="Answer the question of"]') || r.querySelector('.nl-answer-only button'), row = ${ROWS}.find(r => answer(r) && r.textContent.includes(${JSON.stringify(asker)})); answer(row).click(); return true; })()`);
                await waitFor(`!!${DLG}`, `${w}: Answer opens the question of ${asker}`, 6000);
                const said = await ev(`${DLG}.textContent.replace(/\\s+/g, ' ')`);
                await ev(`${DLG}.close(); true`); await waitFor(`!${DLG}`, `${w}: the question of ${asker} closes`, 4000);
                assert.ok(said.includes('Plan for the Reading List app') && said.includes('OK to proceed?') && said.includes('Scope: a single-page app that lists books') && said.includes('see it after a reload.') /* its numbered points are drawn as a list (listsOf): the words, not the "1)" */ && (!twice || said.split('Plan for the Reading List app').length === 3), `${w}: the question of ${asker} is whole in the question it opens${twice ? ' (longer than 500 characters)' : ''}: ` + said.slice(0, 80) + ' \u2026 ' + said.slice(-60));
            }
        }
    } finally { await client.close(); }
})().catch(e => { console.error(e); process.exit(1); });
