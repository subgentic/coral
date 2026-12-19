// The Inbox's Needs you rows with answer buttons by keyboard and screen reader (#10560, on #10400): each button's name says the choice and the agent ("Answer Red for dev"), Tab goes through a row's choices
// then its team link, the agent's avatar (a second "Open dev"), and More, and on to the next row (the row library, task #22474), Enter answers, what came of it is said once in the page's live region ("Answered: Red";
// "That question changed" when it did), and the keyboard is on something when the row leaves or redraws (the next row or its first control, never the page). 1280 px; the agents are mocked, the chat reply and
// the answer are stubbed (inbox_answer_browser's setup, two agents).
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;
const { coralReady } = require('./helpers/wait');

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const { Input } = client;
    const problems = [];
    const sleep = ms => new Promise(r => setTimeout(r, ms)); // sleep-ok: a key's answer and the redraw after it
    const key = async (k, code, text) => { const base = { key: k, code: k === 'Tab' ? 'Tab' : k, windowsVirtualKeyCode: code }; await Input.dispatchKeyEvent({ type: 'keyDown', ...base, ...(text ? { text } : {}) }); await Input.dispatchKeyEvent({ type: 'keyUp', ...base }); await sleep(60); }; // sleep-ok: the answer, the announcement and the redraw come a moment after the key
    const shot = require('./helpers/browser_shot')(Page);
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD }); await Emulation.setFocusEmulationEnabled({ enabled: true });
        for (const [w, h, mobile] of [[1280, 900, false]]) {
            await Emulation.setDeviceMetricsOverride({ width: w, height: h, deviceScaleFactor: 1, mobile }); await Emulation.setTouchEmulationEnabled({ enabled: mobile });
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install();
            await coralReady(ev);
            await ev(`localStorage.removeItem('coral.inbox.tab'); window.__answers = []; window.__multi = false;
                const real = window.fetch; window.fetch = (u, o = {}) => { const url = String(u), m = (o.method || 'GET').toUpperCase();
                    if (m === 'POST' && /\\/answer-prompt$/.test(url)) { window.__answers.push(JSON.parse(o.body)); return Promise.resolve(new Response(JSON.stringify({ ok: true }), { headers: { 'content-type': 'application/json' } })); }
                    if (m === 'GET' && /\\/api\\/sessions\\/live\\/[^/]+\\/chat\\?/.test(url)) return Promise.resolve(new Response(JSON.stringify({ messages: [], total: 0, prompt_options: { question: 'Pick a color:', ask_id: window.__ask || 'ask-1', multi: window.__multi, options: [{ n: 1, label: 'Red', action: 'select' }, { n: 2, label: 'Blue', action: 'select' }, { n: 3, label: 'Always pick Red from now on', action: 'select' }] } }), { headers: { 'content-type': 'application/json' } }));
                    return real(u, o); };
                const entry = window.__m.entry.bind(window.__m); window.__done = []; window.__m.entry = a => ({ ...entry(a), board_job_title: 'QA Engineer', waiting_for_input: !window.__done.includes(a.session_id), waiting_kind: 'permission', waiting_summary: 'Wants to know: Pick a color', waiting_since: a.session_id === 'dev-id' ? '2026-12-01T01:00:00Z' : '2026-12-01T00:00:00Z' }); // a fixed time: without one the rows sort by when this browser first saw them, and qa could come first at CPU x4 (#26238)
                window.__m.add('dev', 'A', 4, { sleeping: false, board_project: 'team-a', session_id: 'dev-id' }); window.__m.add('qa', 'B', 4, { sleeping: false, board_project: 'team-a', session_id: 'qa-id' }); true`);
            await waitFor(`(window.__qaState && window.__qaState.liveSessions || []).length === 2`, `${w}: the agent`, 8000);
            await ev(`window.__qaState.liveSessions = window.__qaState.liveSessions.map(s => ({ ...s, ...window.__m.entry(window.__m.agents[s.session_id]) })); import((window.__coralStatic || '/static/') + 'inbox_tab.js').then(m => m.updateInboxTab()); true`);
            await waitFor(`document.getElementById('nav-tab-hub-inbox-badge').textContent === '2'`, `${w}: waiting badge`, 8000);
            if (mobile) {
                await ev(`document.getElementById('nav-select').click(); true`);
                await waitFor(`!!document.querySelector('#nav-more-menu [data-arg="hub-inbox"]')`, '390: Inbox in the view dropdown', 5000);
                await ev(`document.querySelector('#nav-more-menu [data-arg="hub-inbox"]').click(); true`);
                await waitFor(`!!document.querySelector('#mobile-inbox-list .sidebar-pane')`, '390: the phone list of the Inbox', 8000);
            } else await ev(`document.getElementById('nav-tab-hub-inbox').click(); true`);
            await ev(`import((window.__coralStatic || '/static/') + 'inbox_tab.js').then(m => m.selectInboxTab('needs')).then(() => true)`);
            try { await waitFor(`document.getElementById('group-table-view').dataset.group === 'hub-inbox:needs' && document.querySelectorAll('#group-table-view .inbox-answer').length === 4`, `${w}: the row's two choices`, 10000); } catch (e) { await shot(`inbox-answer-fail-${w}`); throw new Error(e.message + ' ' + await ev(`JSON.stringify([document.getElementById('group-table-view').dataset.group, document.getElementById('group-table-view').innerText.slice(0, 200), document.querySelectorAll('.inbox-answer').length])`)); }
            await waitFor(`(() => { const b = document.querySelector('#group-table-view .inbox-answer'); if (!b) return false; if (window.__seen !== b) { window.__seen = b; window.__seenAt = performance.now(); return false; } return performance.now() - window.__seenAt > 500; })()`, `${w}: the table has settled (the same choice for half a second)`, 8000);
            // (1) names: the choice and the agent
            const names = await ev(`[...document.querySelectorAll('#group-table-view .nl-row')].map(r => [...r.querySelectorAll('button')].map(b => b.getAttribute('aria-label') || b.textContent.trim()).filter(x => /^(Open (qa|dev)|Answer .* for )/.test(x)))`);
            const want = [['Open dev', 'Answer Red for dev', 'Answer Blue for dev', 'Open dev'], ['Open qa', 'Answer Red for qa', 'Answer Blue for qa', 'Open qa']]; // #20203: a sole menu action is a direct button at both widths; the agent's name in the line and its avatar both open it

            if (JSON.stringify(names) !== JSON.stringify(want)) problems.push(`${w}: each button's name says the agent and the choice, in reading order: ${JSON.stringify(names)}`);
            // (2) Tab order: from the first choice through the row and on to the next row's
            await ev(`document.querySelector('#group-table-view .nl-row .agent-name').focus(); true`);
            const where = () => ev(`(() => { const a = document.activeElement; return !a || a === document.body ? 'the page (nothing)' : (a.getAttribute('aria-label') || a.textContent.trim()).slice(0, 40); })()`);
            const order = [await where()];
            const dismissShown = w >= 768; // a phone's row stays one line: its Dismiss is not drawn there (#11352)
            for (let i = 0; i < (dismissShown ? 6 : 5); i++) { await key('Tab', 9); order.push(await where()); }
            const onQaRow = await ev(`(() => { const a = document.activeElement; return !!a && a.matches('.nl-row') && a.querySelector('.ir-agent')?.getAttribute('aria-label') === 'Open qa'; })()`);
            if (JSON.stringify(order.map(x => x.replace(/ for .*/, ''))) !== JSON.stringify(dismissShown ? ['Open dev', 'Answer Red', 'Answer Blue', 'More actions: Wants to know: Pick a colo', 'Open team-a team page', 'Open dev', 'Unread. Question: Wants to know: Pick a '] /* the line's agent, the choices, the team link (#21538), the avatar, the hover's Dismiss and ⋯, then the next row */ : ['Open dev', 'Answer Red', 'Answer Blue', 'Dismiss: dev', 'Open qa', 'Answer Red']) || !onQaRow) problems.push(`${w}: Tab goes Open, choices, their shared More, team and avatar (#23568 action group), then the next row (qa's: ${onQaRow}): ${JSON.stringify(order)}`);
            // (3) Enter answers dev's Red: said once, the row goes at once and the keyboard moves to the next row
            await ev(`window.__said = []; window.__last = {}; new MutationObserver(() => { for (const id of ['notice-live', 'notice-alert']) { const t = (document.getElementById(id) || {}).textContent; if (t && window.__last[id] !== t) { window.__last[id] = t; window.__said.push(t); } } }).observe(document.body, { childList: true, characterData: true, subtree: true }); true`);
            await waitFor(`(() => { const b0 = [...document.querySelectorAll('#group-table-view .inbox-answer')].find(x => x.getClientRects().length); b0.closest('.nl-row').querySelector('.agent-name').focus(); b0.focus(); return document.activeElement === b0; })()`, `${w}: a choice takes the focus once its row has it`, 5000);
            await key('Enter', 13, '\r'); await waitFor(`window.__answers.length >= 1`, `${w}: the answer is sent`, 5000).catch(async e => { throw new Error(e.message + ' | ' + problems.join(' || ') + ' | ' + await ev(`(() => { const a = document.activeElement; const chain = []; for (let n = a; n && n !== document.body; n = n.parentElement) chain.push(n.tagName + '.' + String(n.className).slice(0, 40) + '#' + n.id); return JSON.stringify([chain.slice(0, 7), a && (a.tagName + '.' + a.className + '|' + (a.getAttribute('aria-label') || a.textContent.slice(0, 30))), window.__answers, [...document.querySelectorAll('.toast')].map(t => t.textContent)]); })()`)); }); await sleep(1500); // sleep-ok: the answer, the announcement and the redraw come a moment after the key
            const said = await ev(`window.__said.filter(t => /Answered/.test(t))`);
            if (said.length !== 1 || !/Answered: Red for dev/.test(said[0])) problems.push(`${w}: the result is said once in the page's live region (said ${JSON.stringify(said)})`);
            const afterAnswer = await where();
            const onNextAtOnce = await ev(`(() => { const r = document.activeElement?.closest('.nl-row'); return !!r && r.querySelector('.ir-agent')?.getAttribute('aria-label') === 'Open qa'; })()`);
            if (!onNextAtOnce) problems.push(`${w}: after answering, the answered row goes at once (task #27951) and the keyboard is on the next row, qa's (it is on ${afterAnswer})`);
            // (4) the agent stops waiting: the row leaves, the keyboard goes to the next row's first control
            await ev(`window.__done = ['dev-id']; window.__qaState.liveSessions = window.__qaState.liveSessions.map(s => ({ ...s, ...window.__m.entry(window.__m.agents[s.session_id]) })); import((window.__coralStatic || '/static/') + 'inbox_tab.js').then(m => m.updateInboxTab()); true`);
            await waitFor(`document.querySelectorAll('#group-table-view .nl-row').length === 1`, `${w}: the row leaves`, 8000); await sleep(800); // sleep-ok: the answer, the announcement and the redraw come a moment after the key
            const afterLeave = await where(), onNext = await ev(`(() => { const r = document.activeElement?.closest('.nl-row'); return !!r && r.querySelector('.ir-agent')?.getAttribute('aria-label') === 'Open qa'; })()`);
            if (!onNext) problems.push(`${w}: when the row leaves, the keyboard goes to the next row, qa's: the row or a control of it (it is on ${afterLeave})`);
            // (5) a question that changed: said, and the keyboard is on a choice of the redrawn row
            await ev(`window.__ask = 'ask-2'; const b1 = document.querySelector('#group-table-view .inbox-answer:last-of-type, #group-table-view .inbox-answer'); b1.closest('.nl-row').querySelector('.agent-name').focus(); b1.focus(); true`);
            await ev(`window.__said.length = 0; true`);
            await key('Enter', 13, '\r'); await sleep(1500); // sleep-ok: the answer, the announcement and the redraw come a moment after the key
            const changed = await ev(`window.__said.filter(t => /changed/.test(t))`);
            if (changed.length !== 1) problems.push(`${w}: "That question changed" is said once (said ${JSON.stringify(changed)})`);
            const afterChanged = await where();
            if (!/^Answer /.test(afterChanged)) problems.push(`${w}: after a changed question the keyboard is on a choice of the redrawn row (it is on ${afterChanged})`);
        }
    } finally { await client.close(); }
    assert.deepEqual(problems, [], 'the Inbox answer buttons by keyboard:\n  ' + problems.join('\n  '));
    console.log('PASS the Inbox answer buttons: named, in order, said once, the keyboard kept');
})().catch(e => { console.error(e); process.exitCode = 1; });
