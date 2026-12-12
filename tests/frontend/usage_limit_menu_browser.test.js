// Claude Code's usage-limit menu is a card in the agent's chat (task #26131, the Operator: "We aren't surfacing these options in the chat"). The chat reply carries the menu the server read off the screen (the
// kind of limit, when it resets as the screen words it, the screen's own choices with their roles); the card heads it "Usage limit reached" with the CLI's words, draws each choice as a button, and sends the one
// pressed through answer-prompt with its number and label. "Switch to usage credits" asks first ("Use paid credits?") and sends nothing on Cancel; "Not now" sends Esc (cancel: true). Nothing is chosen for the
// person. The chat and answer routes are page stubs, no live agent. 1280 and 390 px.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;
const { coralReady } = require('./helpers/wait');

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const S = `(window.__coralStatic || '/static/')`;
    const shot = require('./helpers/browser_shot')(Page);
    const row = { session_id: 'ul1', name: 'coral-go', display_name: 'Backend Dev', agent_type: 'claude', summary: 'x', model: 'claude-opus-5-5', branch: 'main', repo_name: 'coral', working_directory: '/work/p', status: 'idle', server: 'local' };
    const LABELS = ['Stop and wait for limit to reset', 'Wait here, then continue automatically at Dec 16, 6:00pm', 'Switch to usage credits'];
    const MENU = {
        question: 'What do you want to do?', ask_id: 'limit-1',
        usage_limit: { kind: 'weekly', reset: 'Dec 16 at 6pm (America/Los_Angeles)', reset_at: '2026-12-17T02:00:00Z' },
        options: LABELS.map((label, i) => ({ n: i + 1, label, selected: i === 0, action: 'select', role: ['stop', 'wait', 'credits'][i] })),
    };
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        for (const [w, h, mobile] of [[1280, 800, false], [390, 844, true]]) {
            const at = `${w} px: `;
            await Emulation.setDeviceMetricsOverride({ width: w, height: h, deviceScaleFactor: 1, mobile }); await Emulation.setTouchEmulationEnabled({ enabled: mobile });
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install();
            await coralReady(ev, 'startup', 'liveList', 'settings');
            await ev(`(() => { const original = window.fetch; window.__po = ${JSON.stringify(MENU)}; window.__posts = [];
                const json = (b, st = 200) => Promise.resolve(new Response(JSON.stringify(b), { status: st, headers: { 'Content-Type': 'application/json' } }));
                window.fetch = (url, opts = {}) => { const u = new URL(String(url), location.origin);
                    if (u.pathname === '/api/sessions/live/coral-go/chat') return json({ messages: [], total: 0, limit_notice: 'Usage limit reached.', prompt_options: window.__po });
                    if (u.pathname === '/api/sessions/live/coral-go/answer-prompt' && opts.method === 'POST') { window.__posts.push(JSON.parse(opts.body)); window.__po = null; return json({ ok: true, at: Date.now() }); }
                    return original(url, opts); }; return true; })()`);
            await ev(`T.state.liveSessions = ${JSON.stringify([row])}; T.render.renderLiveSessions(T.state.liveSessions); window.selectLiveSession('coral-go', 'claude', 'ul1'); true`);
            await waitFor(`!!document.querySelector('#live-history-messages .chat-needs-input .cni-answer')`, at + 'the usage-limit card', 15000);
            await waitFor(`/Usage limit reached/.test(document.querySelector('#live-history-messages .chat-needs-input .cni-kicker')?.textContent || '')`, at + 'the card is headed by the lazy module', 8000);
            const card = () => ev(`(() => { const c = document.querySelector('#live-history-messages .chat-needs-input'); if (!c) return null; const r = c.getBoundingClientRect();
                return { text: c.textContent.replace(/\\s+/g, ' '), kicker: c.querySelector('.cni-kicker')?.textContent, question: c.querySelector('.cni-question')?.textContent,
                    buttons: [...c.querySelectorAll('.cni-options .cni-answer')].map(b => b.dataset.label), notNow: !!c.querySelector('.cni-answer[data-action=cancel]'), within: r.left >= 0 && r.right <= innerWidth + 1,
                    fits: [...c.querySelectorAll('.cni-answer')].every(b => b.scrollWidth <= b.clientWidth + 1) }; })()`);
            let c = await card();
            assert.equal(c.kicker, 'Usage limit reached', at + 'the heading says what it is: ' + JSON.stringify(c));
            assert.match(c.question, /weekly limit/, at + 'the kind of limit, in the CLI\'s words');
            assert.match(c.question, /resets Dec 16 at 6pm \(America\/Los_Angeles\)/, at + 'and its reset time, as the screen says it');
            assert.match(c.text, /What do you want to do\?/, at + "the menu's own question stays");
            assert.deepEqual(c.buttons, LABELS, at + "each choice is a button, with the screen's own words, in its order");
            assert.ok(c.notNow, at + 'Not now (Esc) is there as the quiet extra');
            assert.ok(c.within && c.fits, at + 'the card and its buttons fit the width: ' + JSON.stringify(c));
            assert.deepEqual(await ev(`window.__posts`), [], at + 'nothing was chosen for the person');
            await shot(`usage-limit-menu-${w}`);
            // a plain choice sends its number and label, and nothing else
            await ev(`document.querySelector('#live-history-messages .cni-answer[data-n="2"]').click(); true`);
            await waitFor(`window.__posts.length === 1`, at + 'the choice is sent', 8000);
            let posts = await ev(`window.__posts`);
            assert.deepEqual([posts[0].n, posts[0].label, posts[0].agent_type, posts[0].session_id], [2, LABELS[1], 'claude', 'ul1'], at + 'Wait here is answered by its number and label: ' + JSON.stringify(posts));
            // credits: asks first; Cancel sends nothing; Use credits sends it
            await ev(`window.__posts = []; window.__po = ${JSON.stringify(MENU)}; true`);
            await ev(`(async () => { const NI = await import(${S} + 'needs_input_card.js'), st = (await import(${S} + 'state.js')).state; const box = document.getElementById('live-history-messages'); NI.promptOptionsBySession.delete('ul1'); NI.syncNeedsInputCard(box, st.currentSession); NI.setPrompt('ul1', ${JSON.stringify(MENU)}); NI.syncNeedsInputCard(box, st.currentSession); return true; })()`); // the answered card went with the screen's menu; the next one is drawn at once
                        await waitFor(`(() => { const b = document.querySelector('#live-history-messages .cni-answer[data-n="3"]'); return !!b && !b.disabled; })()`, at + 'the menu is back (the next poll), its buttons ready', 20000);
            await ev(`document.querySelector('#live-history-messages .cni-answer[data-n="3"]').click(); true`);
            await waitFor(`getComputedStyle(document.getElementById('confirm-modal')).display !== 'none'`, at + 'credits ask first', 8000);
            const ask = await ev(`({ title: document.getElementById('confirm-modal-title').textContent, text: document.getElementById('confirm-modal-message').textContent, yes: document.getElementById('confirm-modal-yes').textContent })`);
            assert.equal(ask.title, 'Use paid credits?', at + 'the question says what it is'); assert.match(ask.text, /paid credits/); assert.equal(ask.yes, 'Use credits');
            await shot(`usage-limit-credits-confirm-${w}`);
            await ev(`document.querySelector('#confirm-modal .btn:not(#confirm-modal-yes)').click(); true`);
            await waitFor(`getComputedStyle(document.getElementById('confirm-modal')).display === 'none' && !document.querySelector('#live-history-messages .cni-answer[data-n="3"]').disabled`, at + 'Cancel closes it and the card is usable again', 8000);
            assert.deepEqual(await ev(`window.__posts`), [], at + 'Cancel sent nothing');
            await ev(`document.querySelector('#live-history-messages .cni-answer[data-n="3"]').click(); true`);
            await waitFor(`getComputedStyle(document.getElementById('confirm-modal')).display !== 'none'`, at + 'asked again', 8000);
            await ev(`document.getElementById('confirm-modal-yes').click(); true`);
            await waitFor(`window.__posts.length === 1`, at + 'Use credits sends the choice', 8000);
            posts = await ev(`window.__posts`);
            assert.deepEqual([posts[0].n, posts[0].label], [3, LABELS[2]], at + 'credits answered once confirmed: ' + JSON.stringify(posts));
            // Not now: Esc, as cancel, with no number
            await ev(`window.__posts = []; window.__po = ${JSON.stringify(MENU)}; true`);
            await ev(`(async () => { const NI = await import(${S} + 'needs_input_card.js'), st = (await import(${S} + 'state.js')).state; const box = document.getElementById('live-history-messages'); NI.promptOptionsBySession.delete('ul1'); NI.syncNeedsInputCard(box, st.currentSession); NI.setPrompt('ul1', ${JSON.stringify(MENU)}); NI.syncNeedsInputCard(box, st.currentSession); return true; })()`); // the answered card went with the screen's menu; the next one is drawn at once
                        await waitFor(`(() => { const b = document.querySelector('#live-history-messages .cni-answer[data-action=cancel]'); return !!b && !b.disabled; })()`, at + 'the menu is back, its buttons ready', 20000);
            await ev(`document.querySelector('#live-history-messages .cni-answer[data-action=cancel]').click(); true`);
            await waitFor(`window.__posts.length === 1`, at + 'Not now is sent', 8000);
            posts = await ev(`window.__posts`);
            assert.deepEqual(posts[0], { session_id: 'ul1', agent_type: 'claude', cancel: true }, at + 'Esc is asked as cancel, with no choice: ' + JSON.stringify(posts));
            // the menu is gone from the screen: the card goes
            await waitFor(`!document.querySelector('#live-history-messages .chat-needs-input .cni-answer')`, at + 'the card goes when the menu does', 15000);
        }
    } finally { await client.close(); }
    console.log('usage_limit_menu_browser: ok');
})().catch(e => { console.error(e); process.exit(1); });
