// The question card holds still and answers (task #27247, the Operator: 'clicking this is not working. It also seems to be flashing'). With a team message waiting, the marker kept itself last in the chat and the card
// moved itself last too, so every update took the card out of the page and put it back. Over 10 s of transcript and marker updates the card is never removed; a mouse press with an update before the release
// still answers, once; the answered card says so while the server still reports the old question, and goes when the agent moves on; Enter on an option answers too. Fetches and feed stubbed. 1280 and 390 px.

const { viewModeJs } = require('./helpers/live_view_mode');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const crypto = require('node:crypto');
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;
const { coralReady, framesJs } = require('./helpers/wait');

const SID = crypto.randomUUID();
const SESSIONS = [{ name: 'coral-go', display_name: 'Lead Dev', agent_type: 'claude', session_id: SID, summary: 'Working', working_directory: '/repo/coral-go' }];
const STUB = `
  (function(){ const Real = window.WebSocket; function Dead(u){ this.url=String(u); this.readyState=3; /* CLOSED: a stand-in that never opens; at 0 the harness waited 10 s per load for it to open, task #27570 */ } Dead.prototype.send=function(){}; Dead.prototype.close=function(){}; Dead.prototype.addEventListener=function(){}; Dead.prototype.removeEventListener=function(){};
    function W(u,p){ if (/\\/ws\\//.test(String(u))) return new Dead(u); return p===undefined? new Real(u): new Real(u,p); } W.prototype=Real.prototype; W.CONNECTING=0; W.OPEN=1; W.CLOSING=2; W.CLOSED=3; window.WebSocket=W; })();
  window.__origFetch = window.fetch.bind(window); window.__answers = []; window.__sessions = []; // the live list the app reads before the test sets its agent is an empty one, never an empty body (JSON.stringify(undefined) answered 'Unexpected end of JSON input' on a slow start, #18937)
  window.fetch = (url, opts) => { const u=String(url); const rel=u.replace(/^https?:\\/\\/[^/]+/,''); const path=rel.split('?')[0]; const m=((opts&&opts.method)||'GET').toUpperCase();
    const json=(b)=>Promise.resolve(new Response(JSON.stringify(b),{status:200,headers:{'Content-Type':'application/json'}}));
    if (m==='POST' && /\\/answer-prompt$/.test(path)) { window.__answers.push(JSON.parse(opts.body)); return json({ ok: true }); }
    if (path==='/api/sessions/live') { window.__liveListServed=(window.__liveListServed||0)+1; return json(window.__sessions); }
    if (/^\\/api\\/sessions\\/live\\/[^/]+\\/chat$/.test(path)) { const msgs = [{ type: 'user', content: 'Plan it.' }].concat(Array.from({ length: window.__said || 0 }, (_, i) => ({ type: 'assistant', content: 'Still looking, step ' + i + '.' }))); return json({ messages: msgs, total: msgs.length, has_more: false, pending: window.__pendingTool || null, ...(window.__promptScreen ? { prompt_options: window.__promptScreen } : {}) }); }
    if (m!=='GET') return json({ok:true});
    if (/^\\/api\\/board\\//.test(path)) return json({});
    return window.__origFetch(url, opts); };`;

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const { Input } = client;
    const problems = [];
    const check = (ok, what) => { if (!ok) problems.push(what); };
    const shot = async n => { const d = process.env.CORAL_SCREENSHOT_DIR; if (!d) return; fs.mkdirSync(d, { recursive: true }); fs.writeFileSync(`${d}/${n}.png`, Buffer.from((await Page.captureScreenshot({ format: 'png' })).data, 'base64')); };
    const S = `(window.__coralStatic || '/static/')`;
    const C = `document.querySelector('#live-history-messages > .chat-needs-input')`;
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD }); await Page.addScriptToEvaluateOnNewDocument({ source: STUB });
        for (const [w, h, mobile] of [[1280, 900, false], [390, 844, true]]) {
            const at = `${w} px`;
            await Emulation.setDeviceMetricsOverride({ width: w, height: h, deviceScaleFactor: 1, mobile }); await Emulation.setTouchEmulationEnabled({ enabled: mobile });
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install();
            await coralReady(ev, 'startup', 'liveList', 'liveListLoaded', 'history', 'settings');
            await ev(`window.__sessions = ${JSON.stringify(SESSIONS)}; window.switchNavTab('agents'); window._coralSetLiveSessions(JSON.parse(JSON.stringify(window.__sessions))); true`);
            await ev(`Promise.resolve(window.selectLiveSession('coral-go', 'claude', ${JSON.stringify(SID)})).then(() => ${viewModeJs('chat')})`);
            await coralReady(ev, 'agentSelected', SID);
            const ask = (id, q) => ev(`window.__pendingTool = { tool_use_id: '${id}', tool_name: 'AskUserQuestion', input: { questions: [{ question: '${q}', options: [{ label: 'Compact' }, { label: 'Roomy' }] }] } };
                window.__promptScreen = { question: '${q}', options: [{ n: 1, label: 'Compact', selected: true, action: 'select' }, { n: 2, label: 'Roomy', action: 'select' }, { n: 3, label: 'Type something.', action: 'text' }] };
                window.__answers = []; import(${S} + 'live_history.js').then(m => m.refreshLiveHistory()).then(() => true)`);
            // one update of everything that changes under an open card: new transcript output, the waiting marker's count, a redraw from the live feed
            const update = n => ev(`(async () => { window.__said = ${n};
                const rows = window._coralGetLiveSessions().map(r => r.session_id === '${SID}' ? { ...r, board_unread: ${n % 3 + 1}, skipped_send: { why: 'the agent has a prompt open', what: 'board message' } } : r); window._coralSetLiveSessions(rows);
                await (await import(${S} + 'waiting.js')).syncWaitingNotice(rows.find(r => r.session_id === '${SID}'));
                await (await import(${S} + 'live_history.js')).refreshLiveHistory();
                (await import(${S} + 'needs_input_card.js')).refreshNeedsInputCard(); return true; })()`);
            await ask('q1', 'Which layout?');
            await waitFor(`!!${C}?.querySelector('.cni-answer[data-n="1"]')`, `${at}: the question card`, 15000);
            await update(1);
            await waitFor(`document.getElementById('live-history-messages').lastElementChild?.id === 'composer-waiting-notice'`, `${at}: the waiting marker is under the card`, 8000);
            await ev(framesJs(3, 300));
            await ev(`document.activeElement?.blur(); window.__gone = 0; new MutationObserver(list => { for (const m of list) for (const n of m.removedNodes) if (n.classList?.contains('chat-needs-input') || n.classList?.contains('cni-answer') || n.classList?.contains('cni-options')) window.__gone++; }).observe(document.getElementById('live-history-messages'), { childList: true, subtree: true }); true`);
            for (let n = 2; n < 22; n++) { await update(n); await ev(`new Promise(r => setTimeout(r, 500))`); } // sleep-ok: the updates are spread over 10 s, as a working agent's are
            const gone = await ev(`window.__gone`);
            check(gone === 0, `${at}: the card was taken out of the page ${gone} times in 10 s of updates`);
            check(await ev(`(() => { const c = ${C}, m = document.getElementById('composer-waiting-notice'); return !!(c.compareDocumentPosition(m) & Node.DOCUMENT_POSITION_FOLLOWING) && [...document.querySelectorAll('#live-history-messages > .chat-bubble.assistant')].every(b => b.compareDocumentPosition(c) & Node.DOCUMENT_POSITION_FOLLOWING); })()`), `${at}: the card stays below the new output and above the waiting marker`);
            await shot(`question-card-${w}`);
            // a mouse press, an update, then the release: the click still lands, and answers once
            const p = await ev(`(() => { const b = ${C}.querySelector('.cni-answer[data-n="1"]'); b.scrollIntoView({ block: 'center' }); const r = b.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
            await Input.dispatchMouseEvent({ type: 'mousePressed', x: p.x, y: p.y, button: 'left', clickCount: 1 });
            await update(22);
            await Input.dispatchMouseEvent({ type: 'mouseReleased', x: p.x, y: p.y, button: 'left', clickCount: 1 });
            try { await waitFor(`window.__answers.length === 1`, 'answered', 5000); } catch { problems.push(`${at}: the click with an update under it answered ${await ev(`window.__answers.length`)} times`); }
            // the server still reports the old question (the screen and the pending call): the card says what was answered and asks nothing
            const says = `/You answered: Compact/.test(${C}?.textContent || '') && !${C}.querySelector('.cni-answer')`;
            try { await waitFor(says, 'answered card', 5000); } catch { problems.push(`${at}: the card does not say what was answered: ${await ev(`(${C}?.textContent || 'no card').slice(0, 200)`)}`); }
            await update(23); await update(24);
            check(await ev(says), `${at}: a reply that still names the old question does not ask it again`);
            await shot(`question-answered-${w}`);
            await ev(`window.__pendingTool = null; window.__promptScreen = null; true`);
            await update(25);
            try { await waitFor(`!${C}`, 'gone', 5000); } catch { problems.push(`${at}: the card stays after the agent moved on`); }
            // the next question, answered with the keyboard
            await ask('q2', 'Which colour?');
            await update(26);
            try {
                await waitFor(`!!${C}?.querySelector('.cni-answer[data-n="2"]')`, 'second question', 8000);
                await ev(`${C}.querySelector('.cni-answer[data-n="2"]').focus(); true`);
                for (const type of ['keyDown', 'keyUp']) await Input.dispatchKeyEvent({ type, key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, ...(type === 'keyDown' ? { text: '\r' } : {}) });
                await waitFor(`window.__answers.length === 1 && window.__answers[0].n === 2 && /You answered: Roomy/.test(${C}?.textContent || '')`, 'keyboard answer', 5000);
            } catch { problems.push(`${at}: Enter on option 2 does not answer it once: ${await ev(`JSON.stringify(window.__answers)`)}`); }
            await ev(`window.__pendingTool = null; window.__promptScreen = null; window.__said = 0; true`);
        }
        assert.deepEqual(problems, [], problems.join('\n'));
        console.log('PASS question_card_hold: the card stays in the page, answers a click and Enter once, says the answer and goes when the agent moves on');
    } finally { await client.close(); }
})().catch(e => { console.error(e); process.exit(1); });
