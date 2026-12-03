// Task #23843: the Open question dialog (inbox_agent_card.js) has a Dismiss for every kind of question, a multi-select's too, at 1280 and 390: it calls dismiss-wait, closes the dialog and sends nothing to the agent.
// Task #23867: the multi-select question's Needs you row has Dismiss in its More menu too, and it calls dismiss-wait the same way. Fixture from inbox_answer_browser.
// Answering from the Inbox (#10400, Beta tester #10394): a Needs you row for an agent that asks a question carries the card's own choices as buttons; one press sends the answer through the chat card's route
// (POST .../answer-prompt, with the number and the label), the row says Answered and goes when the agent stops waiting, and the agent is not opened. A question with a multi-select has no buttons. Keyboard (Tab, Enter)
// and a 44 px target at 390. 1280 and 390 px, isolated dev server; the agents are mocked, the chat reply and the answer are stubbed.
// Task #22535 (mock v4): a phone row's choices start under its title (slot L5), not at a fixed left edge.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;
const { coralReady } = require('./helpers/wait');

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    
    const shot = async n => { const d = process.env.CORAL_SCREENSHOT_DIR; if (!d) return; fs.mkdirSync(d, { recursive: true }); fs.writeFileSync(`${d}/${n}.png`, Buffer.from((await Page.captureScreenshot({ format: 'png' })).data, 'base64')); };
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD }); await Emulation.setFocusEmulationEnabled({ enabled: true });
        for (const [w, h, mobile] of [[1280, 900, false], [390, 844, true]]) {
            await Emulation.setDeviceMetricsOverride({ width: w, height: h, deviceScaleFactor: 1, mobile }); await Emulation.setTouchEmulationEnabled({ enabled: mobile });
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install();
            await coralReady(ev);
            await ev(`localStorage.removeItem('coral.inbox.tab'); window.__answers = []; window.__multi = false; window.__dismissed = [];
                const real = window.fetch; window.fetch = (u, o = {}) => { const url = String(u), m = (o.method || 'GET').toUpperCase();
                    if (m === 'POST' && /\\/dismiss-wait$/.test(url)) { window.__dismissed.push(JSON.parse(o.body)); return Promise.resolve(new Response(JSON.stringify({ ok: true, dismissed: true }), { headers: { 'content-type': 'application/json' } })); }
                    if (m === 'POST' && /\\/answer-prompt$/.test(url)) { window.__answers.push(JSON.parse(o.body)); return Promise.resolve(new Response(JSON.stringify({ ok: true }), { headers: { 'content-type': 'application/json' } })); }
                    if (m === 'GET' && /\\/api\\/sessions\\/live\\/[^/]+\\/chat\\?/.test(url)) return Promise.resolve(new Response(JSON.stringify({ messages: [], total: 0, prompt_options: { question: 'Pick a color:', ask_id: 'ask-1', multi: window.__multi, options: [{ n: 1, label: 'Red', action: 'select' }, { n: 2, label: 'Blue', action: 'select' }, { n: 3, label: 'Always pick Red from now on', action: 'select' }] } }), { headers: { 'content-type': 'application/json' } }));
                    return real(u, o); };
                const entry = window.__m.entry.bind(window.__m); window.__waiting = true; window.__m.entry = a => ({ ...entry(a), board_job_title: 'QA Engineer', waiting_for_input: window.__waiting, waiting_kind: window.__kind || 'permission', waiting_summary: 'Wants to know: Pick a color' });
                window.__m.add('qa', 'A', 4, { sleeping: false, board_project: 'team-a', session_id: 'qa-id' }); true`);
            await waitFor(`(window.__qaState && window.__qaState.liveSessions || []).length === 1`, `${w}: the agent`, 8000);
            for (const multi of [true, false]) {
                await ev(`window.__multi = ${multi}; window.__dismissed = []; true`);
                await ev(`import((window.__coralStatic || '/static/') + 'inbox_agent_card.js').then(m => { const s = { ...window.__qaState.liveSessions[0], waiting_for_input: true, waiting_kind: 'permission' }; m.openAgentCard(s); return true; })`);
                await waitFor(`!!document.querySelector('dialog.inbox-card-dialog .inbox-ask-buttons')`, `${w} multi=${multi}: the dialog`, 8000);
                await waitFor(`document.querySelector('dialog.inbox-card-dialog .inbox-card-body').children.length > 0`, `${w} multi=${multi}: the card is read`, 8000);
                const names = await ev(`[...document.querySelectorAll('dialog.inbox-card-dialog .inbox-ask-buttons button')].map(b => b.textContent.trim())`);
                assert.deepEqual(names, ['Open agent', 'Dismiss', 'Close'], `${w} multi=${multi}: Dismiss sits beside Open agent`);
                const fit = await ev(`[...document.querySelectorAll('dialog.inbox-card-dialog .inbox-ask-buttons button')].every(b => { const r = b.getBoundingClientRect(); return r.width > 0 && r.left >= 0 && r.right <= innerWidth; })`);
                assert.ok(fit, `${w} multi=${multi}: the three buttons are whole on screen`);
                const d = process.env.CORAL_SCREENSHOT_DIR; if (d) { fs.mkdirSync(d, { recursive: true }); fs.writeFileSync(`${d}/dialog-${w}-${multi ? 'multi' : 'single'}.png`, Buffer.from((await Page.captureScreenshot({ format: 'png' })).data, 'base64')); }
                await ev(`[...document.querySelectorAll('dialog.inbox-card-dialog .inbox-ask-buttons button')].find(b => b.textContent.trim() === 'Dismiss').click(); true`);
                await waitFor(`window.__dismissed.length === 1 && !document.querySelector('dialog.inbox-card-dialog')`, `${w} multi=${multi}: dismiss-wait is called and the dialog closes`, 8000);
                assert.equal(await ev(`window.__dismissed[0].session_id`), 'qa-id', `${w}: for this agent`);
                assert.equal(await ev(`window.__answers.length`), 0, `${w}: nothing answered for the agent`);
            }
            // Task #23867: the same multi-select question as a Needs you row. Its More menu lists Dismiss, which calls dismiss-wait for this agent and answers nothing.
            await ev(`window.__multi = true; window.__kind = 'question'; window.__dismissed = []; window.__answers = []; window.__qaState.liveSessions = window.__qaState.liveSessions.map(s => ({ ...s, ...window.__m.entry(window.__m.agents[s.session_id]) })); true`);
            if (mobile) { // the phone's real path: the view menu, then the Inbox's list
                await ev(`document.getElementById('nav-select').click(); true`);
                await waitFor(`!!document.querySelector('#nav-more-menu [data-arg="hub-inbox"]')`, `${w}: Inbox in the view menu`, 5000);
                await ev(`document.querySelector('#nav-more-menu [data-arg="hub-inbox"]').click(); true`);
            } else await ev(`document.getElementById('nav-tab-hub-inbox').click(); true`);
            await ev(`import((window.__coralStatic || '/static/') + 'inbox_tab.js').then(m => m.selectInboxTab('needs')).then(() => import((window.__coralStatic || '/static/') + 'inbox_tab.js')).then(m => m.updateInboxTab()).then(() => true)`);
            const ROW = `[...document.querySelectorAll('#group-table-view .nl-row')].find(r => /Pick a color/.test(r.textContent))`;
            await waitFor(`!!(${ROW})`, `${w}: the multi-select question's Needs you row`, 10000);
            await ev(`(${ROW}).querySelector('.ir-more').click(); true`);
            // the row's open menu is read, and later pressed, in the same look as the wait: a late list read redraws the row, and its new More opens again a moment later with
            // an empty menu, so a separate read after the wait found the new row's menu empty (task #23926: '[]' 9 of 10 under --stress)
            const openMenu = then => `new Promise(done => { const t0 = Date.now(); const tick = () => { const row = ${ROW}, t = row && row.querySelector('.ir-more[aria-expanded=true]'), m = t && document.getElementById(t.getAttribute('aria-controls')), items = m ? [...m.querySelectorAll('[role=menuitem]')].filter(b => b.getClientRects().length) : []; if (items.length) done(${then}); else if (Date.now() - t0 > 5000) done(null); else setTimeout(tick, 50); }; tick(); })`;
            const items = await ev(openMenu(`items.map(b => b.textContent.trim())`));
            assert.ok(items, `${w}: the row's More menu opens`);
            assert.ok(items.includes('Dismiss'), `${w}: a multi-select question row's More menu lists Dismiss (#23843, task #23867): ` + JSON.stringify(items));
            await shot(`row-more-${w}`);
            assert.equal(await ev(openMenu(`(b => (b && b.click(), !!b))(items.find(b => b.textContent.trim() === 'Dismiss'))`)), true, `${w}: the row's More menu still lists Dismiss to press`);
            await waitFor(`window.__dismissed.length === 1`, `${w}: Dismiss in the row's More menu calls dismiss-wait`, 8000);
            assert.equal(await ev(`window.__dismissed[0].session_id`), 'qa-id', `${w}: the row's Dismiss is for this agent`);
            assert.equal(await ev(`window.__answers.length`), 0, `${w}: the row's Dismiss answers nothing for the agent`);
            console.log(`   ${w} ok`);
        }
        console.log('PASS the Open question dialog has Dismiss for a multi-select and a single-select question; a multi-select row\'s More menu has Dismiss and it dismisses');
    } finally { await client.close(); }
})().catch(e => { console.error(e); process.exitCode = 1; });
