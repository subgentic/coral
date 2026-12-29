// Task #25811 (the Operator's photo): a permission request that holds characters that can hide what it does showed its note as a red error INSIDE the message box, cut off at the right edge, while Open terminal
// and Dismiss sat far above it. Now the note is the request card's own, above the composer, as every permission prompt's is: a calm warning box that wraps the whole note, the request with its <U+....>
// marks in the box that scrolls when it is long, and the two actions together, Reject and Open terminal, never an Allow. A Reject the server refuses (409 only_reject) leaves the message box a plain
// input: nothing is said under it. Both of permreview's notes are drawn: the hidden-character one, and the longer-than-shown one (a request Coral did not read in full: no Reject, Open terminal the main
// button). The card is drawn by needs_input_card.js and finished by the lazy card_attach.js; the answer-prompt route is a page stub. 1280 and 390 px, light and dark.
const fs = require('node:fs');
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;
const { coralReady, framesJs } = require('./helpers/wait');

const HIDDEN = "This request holds characters that can hide what it does (marked <U+....> below). It can only be rejected here: read it in the terminal.";
const TOO_LONG = "This request is longer than the 4000 bytes shown and holds characters that can hide what it does (marked <U+....> below). Coral cannot answer it here: answer it in the agent's terminal.";
const COMMAND = "grep -rn 'a<U+200B>b' notes/ && python3 -c 'print(\"<U+202E>gnirts\")' && " + 'echo checking the scratch notes for hidden characters; '.repeat(12);
const YNA = ['Yes', "Yes, and don't ask again for grep commands", 'No'];

(async () => {
    const { client, Page, Emulation, ev, PRELOAD, install } = await connect();
    const failures = [], S = `(window.__coralStatic || '/static/')`;
    const check = (ok, what) => { if (!ok) failures.push(what); };
    const shot = async n => { const d = process.env.CORAL_SCREENSHOT_DIR; if (!d) return; fs.mkdirSync(d, { recursive: true }); fs.writeFileSync(`${d}/${n}.png`, Buffer.from((await Page.captureScreenshot({ format: 'png' })).data, 'base64')); };
    // The card of a Claude agent whose pending tool can only be rejected (input.note is the server's permreview note), drawn above a stand-in message box.
    const card = (input) => ev(`(async () => { const [NI, { state: st }, LH] = await Promise.all([import(${S} + 'needs_input_card.js'), import(${S} + 'state.js'), import(${S} + 'live_history.js'), import(${S} + 'card_attach.js')]); const sid = 'or-sid';
        LH.resetLiveHistory();
        const row = { session_id: sid, name: 'orch', type: 'live', agent_type: 'claude', display_name: 'Orchestrator', waiting_for_input: true, waiting_kind: 'permission', waiting_summary: 'Wants to run a command' };
        st.liveSessions = [row]; st.currentSession = row;
        NI.pendingToolBySession.clear(); NI.promptOptionsBySession.clear();
        NI.pendingToolBySession.set(sid, { tool_use_id: 'toolu_1', tool_name: 'Bash', input: ${JSON.stringify(input)} });
        NI.promptOptionsBySession.set(sid, { question: 'Do you want to proceed?', options: ${JSON.stringify(YNA)}.map((label, i) => ({ n: i + 1, label, action: 'select', selected: i === 0 })), ask_id: 'ask1', po: {} });
        document.getElementById('q-box')?.remove(); const box = document.body.appendChild(Object.assign(document.createElement('div'), { id: 'q-box', className: 'chat-messages chat-prose' }));
        box.style.cssText = 'position:fixed;left:0;top:0;width:' + Math.min(innerWidth, 720) + 'px;max-height:100vh;overflow:auto;z-index:99999;background:var(--bg-primary);padding:12px;box-sizing:border-box';
        NI.syncNeedsInputCard(box, row);
        const c = box.querySelector('.chat-needs-input'); for (let i = 0; i < 100 && !c.classList.contains('cni-only-reject'); i++) await new Promise(r => setTimeout(r, 20));
        return true; })()`);
    const read = () => ev(`(() => { const c = document.querySelector('#q-box .chat-needs-input'), n = c.querySelector('.cni-note'), t = c.querySelector('.cni-target'), foot = c.querySelector('.cni-foot');
        const ncs = n && getComputedStyle(n), rgb = s => (String(s).match(/\\d+(\\.\\d+)?/g) || []).map(Number);
        const bg = ncs ? rgb(ncs.backgroundColor) : [], fg = ncs ? rgb(ncs.color) : [];
        const actions = foot ? [...foot.querySelectorAll('button')].filter(b => b.getClientRects().length).map(b => ({ text: b.textContent.trim(), btn: b.classList.contains('btn'), primary: b.classList.contains('btn-primary'), h: Math.round(b.getBoundingClientRect().height) })) : [];
        return { calm: c.classList.contains('cni-only-reject'), note: n ? n.textContent : null,
            noteWraps: !!n && n.scrollWidth <= n.clientWidth + 1 && ncs.whiteSpace !== 'nowrap' && ncs.overflow !== 'hidden' && ncs.textOverflow !== 'ellipsis',
            noteBoxed: !!n && bg.length >= 3 && (bg.length < 4 || bg[3] > 0) && parseFloat(ncs.borderTopWidth) > 0,
            noteNotRed: !!n && !(fg[0] > 150 && fg[1] < 110 && fg[2] < 110),
            noteInCard: !!n && !n.closest('#composer-error, #command-pane'),
            target: t ? t.textContent : null, targetScrolls: !!t && ['auto', 'scroll'].includes(getComputedStyle(t).overflowY) && t.scrollWidth <= t.clientWidth + 1,
            actions, together: (() => { const b = actions.map(a => a.text); const i = b.indexOf('Reject'); return i >= 0 && b[i + 1] === 'Open terminal'; })(),
            allow: [...c.querySelectorAll('button')].some(b => /^(\\d\\s*)?(yes|allow)/i.test(b.textContent.trim())),
            pageFits: document.documentElement.scrollWidth <= innerWidth + 1, cardFits: c.scrollWidth <= c.clientWidth + 1 }; })()`);
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        for (const [w, h, mobile] of [[1280, 800, false], [390, 844, true]]) {
            await Emulation.setDeviceMetricsOverride({ width: w, height: h, deviceScaleFactor: 1, mobile }); await Emulation.setTouchEmulationEnabled({ enabled: mobile });
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev);
            for (const theme of ['light', 'dark']) {
                const at = `${w} ${theme}: `;
                await ev(`document.documentElement.setAttribute('data-theme', '${theme}'); true`);
                // 1. the hidden-character note: a calm box on the card, wrapped whole; the request with its marks; Reject and Open terminal together, no Allow
                await card({ command: COMMAND, description: 'Check the notes', only_reject: true, note: HIDDEN });
                await ev(framesJs(4));
                let r = await read();
                check(r.calm, at + 'the card is drawn as a request that can only be rejected');
                check(r.note === HIDDEN && r.noteInCard, at + 'the whole note is on the card, not in the message box: ' + JSON.stringify(r.note));
                check(r.noteWraps, at + 'the note wraps: nothing is cut off at the edge');
                check(r.noteBoxed && r.noteNotRed, at + 'the note is a calm warning box, not the red of an error');
                check(!!r.target && r.target.includes('<U+200B>') && r.target.includes('<U+202E>') && !/[\u200b\u202e]/.test(r.target) && r.targetScrolls, at + 'the request shows its <U+....> marks, in a box that scrolls: ' + JSON.stringify(r.target && r.target.slice(0, 80)));
                check(r.together, at + 'Reject and Open terminal sit together: ' + JSON.stringify(r.actions));
                check(r.actions.filter(a => a.text === 'Reject' || a.text === 'Open terminal').every(a => a.btn && (!mobile || a.h >= 40)), at + 'both are buttons (touch targets on a phone): ' + JSON.stringify(r.actions));
                check(!r.allow, at + 'no Yes or Allow anywhere on the card');
                check(r.pageFits && r.cardFits, at + 'nothing sideways');
                await shot(`only-reject-card-${w}-${theme}`);
                // 2. Reject refused by the server (409 only_reject): the message box stays a plain input, nothing is said under it
                const refused = await ev(`(async () => { const original = window.fetch; const err = document.getElementById('composer-error'); if (err) err.hidden = true; let posted = null;
                    window.fetch = (url, opts = {}) => { const u = new URL(String(url), location.origin);
                        if (u.pathname.endsWith('/answer-prompt') && opts.method === 'POST') { posted = JSON.parse(opts.body); return Promise.resolve(new Response(JSON.stringify({ error: ${JSON.stringify(HIDDEN)}, code: 'only_reject' }), { status: 409, headers: { 'Content-Type': 'application/json' } })); }
                        if (u.pathname.endsWith('/chat') && (!opts.method || opts.method === 'GET')) return Promise.resolve(new Response(JSON.stringify({ messages: [], total: 0, start: 0, has_more: false }), { status: 200, headers: { 'Content-Type': 'application/json' } }));
                        return original(url, opts); };
                    try { const m = await import(${S} + 'prompt_answer.js'); const c = document.querySelector('#q-box .chat-needs-input'), b = c.querySelector('.cni-reject') || [...c.querySelectorAll('.cni-answer')].find(x => x.dataset.label === 'No');
                        await m.sendPromptAnswer(c, Number(b.dataset.n), b.dataset.label, 'select');
                        // sendPromptAnswer fires a background refreshLiveHistory() on refusal (#28638); drain it against the stubbed /chat before restoring fetch so it cannot clobber the next card's state (#30019).
                        await Promise.resolve();
                        await (await import(${S} + 'live_history.js')).refreshLiveHistory();
                    } finally { window.fetch = original; }
                    return { exists: !!err, shown: !!err && !err.hidden, text: err ? err.textContent : '', posted }; })()`);
                check(!!refused.posted && refused.posted.label === 'No', at + 'Reject answers the refusing option: ' + JSON.stringify(refused.posted));
                check(refused.exists && !refused.shown && !refused.text.includes('hide what it does'), at + 'the refusal is not said inside the message box: ' + JSON.stringify(refused));
                // 3. the longer-than-shown note (permreview's other one): not read in full, so no Reject; Open terminal is the main button; the note is the same calm box
                await card({ command: 'x'.repeat(4000), only_reject: true, unreadable: true, note: TOO_LONG });
                await ev(framesJs(4));
                r = await read();
                check(r.note === TOO_LONG && r.noteWraps && r.noteBoxed && r.noteNotRed, at + 'the too-long note is the same calm box, wrapped whole: ' + JSON.stringify(r.note));
                check(!r.actions.some(a => a.text === 'Reject') && r.actions.some(a => a.text === 'Open terminal' && a.primary), at + 'not read in full: no Reject, Open terminal is the main button: ' + JSON.stringify(r.actions));
                check(!r.allow && r.pageFits && r.cardFits, at + 'no Allow, nothing sideways');
                await shot(`only-reject-too-long-${w}-${theme}`);
            }
        }
    } finally { await client.close(); }
    if (failures.length) { console.error(failures.join('\n')); process.exit(1); }
    console.log('only_reject_card_browser: ok');
})().catch(e => { console.error(e); process.exit(1); });
