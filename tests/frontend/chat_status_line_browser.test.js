// The chat never jumps while the agent works (task #26640, the Operator's Option B of task #26626's mock: "no jumping in chat"). What the agent is doing is one
// fixed 44 px status line under the chat, above the message box, outside the scrolling chat: the pulsing dots, the elapsed time beside Working, the step and live facts;
// not working, nothing (task #26742). The line is the same height working, scrolled up and idle, and the chat's own height never changes (no Working row at its tail,
// no 56 px lane when Jump to latest shows). A reader scrolled up while a turn streams (it starts, steps arrive, 30 s pass, step groups roll up, it ends) keeps the
// message they read within 1 px. A small move up (a trackpad's few pixels) unpins at once: the next step does not pull the reader back down. Terminal (the
// agent's own terminal, no new output panel) is a 44 px target on a phone. A screen reader hears the line politely, on a step change only, never on the clock.
// 1280 and 390 px, light and dark, a real chat page (the transcript served by agent_view_harness's in-page mock); CORAL_SCREENSHOT_DIR keeps working, scrolled-up and idle shots.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;
const { framesJs } = require('./helpers/wait');
const SHOTS = process.env.CORAL_SCREENSHOT_DIR;

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const Input = client.Input;
    const S = `(window.__coralStatic || '/static/')`;
    const C = `document.getElementById('live-history-messages')`;
    const frames = framesJs(2);
    const problems = [];
    const shot = async n => { if (!SHOTS) return; fs.mkdirSync(SHOTS, { recursive: true }); fs.writeFileSync(`${SHOTS}/${n}.png`, Buffer.from((await Page.captureScreenshot({ format: 'png' })).data, 'base64')); };
    // the agent's transcript grows: a reply, or a step (a tool call and its result)
    const add = (kind, n = 1) => ev(`(async () => { const a = window.__m.agents['sl-id']; for (let i = 0; i < ${n}; i++) { const k = a.msgs.length;
        if (${JSON.stringify(kind)} === 'text') a.msgs.push({ type: 'assistant', text: 'reply ' + k + ' ' + 'lorem ipsum '.repeat(30) });
        else { const id = 't' + k; a.msgs.push({ type: 'assistant', text: '', tool_uses: [{ name: 'Bash', tool_use_id: id, input_summary: 'go test ./internal/queue ' + k, description: 'go test ./internal/queue ' + k }] }, { type: 'tool_result', tool_use_id: id, tool_name: 'Bash', content: 'ok' }); } }
        await (await import(${S} + 'live_chat.js')).refreshLiveHistory(); await ${frames}; return true; })()`);
    // two more step groups side by side at the tail (what a Coral notice starting new work does): the run rolls up under one bar
    const rollUp = () => ev(`(async () => { const cc = await import(${S} + 'chat_content.js'); const m = await import(${S} + 'pending_messages.js'); const c = ${C};
        for (const k of [1, 2]) { const el = document.createElement('div'); el.className = 'tool-call'; el.innerHTML = '<span class="tool-call-label">Bash: roll ' + k + '</span>'; cc.appendWork(c, el, { newGroup: true }); }
        m.syncWorkingIndicator(c, T.state.currentSession); await ${frames}; return true; })()`);
    const setWorking = on => ev(`(async () => { const m = await import(${S} + 'pending_messages.js'); const sid = T.state.currentSession.session_id; T.state.liveSessions = [{ session_id: sid, name: 'sl', working: ${on}, done: ${!on}, agent_type: 'claude' }]; m.syncWorkingIndicator(${C}, T.state.currentSession); try { (await import(${S} + 'chat_status_bar.js')).syncStatusBar(${C}, T.state.currentSession); } catch { /* the base has no line: its jumps are what the test lists */ } await ${frames}; return true; })()`);
    // 31 s go by: the clock moves (the page's own Date.now, for the line's one-second tick)
    const later = secs => ev(`(async () => { const real = window.__realNow || Date.now; window.__realNow = real; Date.now = () => real() + ${secs} * 1000; return true; })()`).then(() => waitFor(`!document.getElementById('chat-status-bar') || document.getElementById('chat-status-bar')._turn?.secs >= ${secs}`, `the line's clock at ${secs} s`, 5000));
    const restoreClock = () => ev(`(() => { if (window.__realNow) { Date.now = window.__realNow; delete window.__realNow; } return true; })()`);
    const dist = () => ev(`Math.round(${C}.scrollHeight - ${C}.scrollTop - ${C}.clientHeight)`);
    const scrollToDist = d => ev(`(async () => { const c = ${C}; c.scrollTop = c.scrollHeight - c.clientHeight - ${d}; c.dispatchEvent(new Event('scroll')); await ${frames}; return true; })()`);
    const stamp = () => ev(`(() => { const c = ${C}, cr = c.getBoundingClientRect(); c.querySelectorAll('[data-qa]').forEach(e => delete e.dataset.qa); const inView = [...c.querySelectorAll('.chat-bubble')].filter(e => e.getBoundingClientRect().bottom > cr.top + 40 && e.getBoundingClientRect().top < cr.bottom - 40), el = inView.find(e => e.getBoundingClientRect().top > cr.top + 20) || inView[0]; el.dataset.qa = 'A'; return el.getBoundingClientRect().top - cr.top; })()`);
    const off = () => ev(`(() => { const c = ${C}, e = c.querySelector('[data-qa="A"]'); return e ? e.getBoundingClientRect().top - c.getBoundingClientRect().top : null; })()`);
    // the line and the chat: where they are, how tall, what they say
    const bar = () => ev(`(() => { const b = document.getElementById('chat-status-bar'), c = ${C}; const chat = { chatH: c.clientHeight, visibleGroups: [...c.querySelectorAll(':scope > .work-group, :scope > .work-rollup')].filter(e => e.getClientRects().length).length, working: !!c.querySelector(':scope > .chat-working') };
        if (!b || !b.getClientRects().length) return chat;
        const r = b.getBoundingClientRect(), t = b.querySelector('.chat-status-terminal'), tr = t && t.getBoundingClientRect(), live = b.querySelector('[role="status"]');
        return { ...chat, h: r.height, top: r.top, chatBottom: c.getBoundingClientRect().bottom, inChat: c.contains(b), text: b.querySelector('.chat-status-text')?.textContent || '',
            state: b.dataset.state, term: t ? { h: tr.height, w: tr.width, label: [...t.children].filter(e => e.getClientRects().length).map(e => e.textContent).join(''), action: t.dataset.onClick } : null, said: live ? live.textContent : null, polite: live ? (live.getAttribute('aria-live') || 'polite') : null,
        }; })()`);
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        for (const [w, h, mobile, theme] of [[1280, 900, false, 'dark'], [1280, 900, false, 'light'], [390, 844, true, 'dark'], [390, 844, true, 'light']]) {
            const at = `${w}-${theme}: `;
            await Emulation.setDeviceMetricsOverride({ width: w, height: h, deviceScaleFactor: 1, mobile }); await Emulation.setTouchEmulationEnabled({ enabled: mobile });
            await Page.navigate({ url: BASE }); await Page.loadEventFired(); await install();
            await ev(`(() => {
                const orig = window.fetch.bind(window);
                window.fetch = (u, o) => String(u).includes('/background-jobs?')
                    ? Promise.resolve(Response.json({ jobs: [{ id: 1, status: 'running' }, { id: 2, status: 'starting' }] })) : orig(u, o);
            })()`);
            await ev(`localStorage.setItem('coral-live-view-mode', 'chat'); window.__m.add('sl', 'sl', 150, { sleeping: false }); true`);
            await ev(`window.selectLiveSession('sl', 'claude', 'sl-id', 'local'); true`);
            await ev(`document.documentElement.dataset.theme = ${JSON.stringify(theme)}; true`);
            await waitFor(`${C}.scrollHeight > ${C}.clientHeight * 3 && ${C}.scrollHeight - ${C}.scrollTop - ${C}.clientHeight < 50`, at + 'the chat at the bottom', 8000);
            await setWorking(false);

            // idle: the line is there, 44 px, under the chat and outside it
            const idle0 = await bar();
            const H = idle0.chatH;
            const fixed = (what, b) => {
                if (b.chatH !== H) problems.push(`${at}${what}: the chat's height changed ${H} -> ${b.chatH} px`);
                if (b.working) problems.push(`${at}${what}: a Working row is in the chat`);
                if (b.h === undefined) { problems.push(`${at}${what}: no status line under the chat (#chat-status-bar)`); return; }
                if (Math.abs(b.h - 44) > 0.5) problems.push(`${at}${what}: the status line is ${b.h} px tall, not 44`);
                if (b.inChat) problems.push(`${at}${what}: the status line is inside the scrolling chat`);
                if (Math.abs(b.top - b.chatBottom) > 1) problems.push(`${at}${what}: the status line is not right under the chat (${Math.round(b.top - b.chatBottom)} px)`);
            };
            fixed('idle', idle0);
            if (idle0.state !== 'idle' || idle0.text !== '') problems.push(`${at}idle: the line says ${JSON.stringify(idle0.text)} (${idle0.state}), not nothing (task #26742)`);
            if (!idle0.term || idle0.term.action !== 'terminal-view-open' || idle0.term.label !== 'Terminal') problems.push(`${at}no Terminal button that opens the agent's terminal: ${JSON.stringify(idle0.term)}`);
            else if (mobile && (idle0.term.h < 44 || idle0.term.w < 44)) problems.push(`${at}Terminal is ${Math.round(idle0.term.w)}x${Math.round(idle0.term.h)}, under 44 px`);
            if (idle0.polite !== 'polite') problems.push(`${at}the line's status region is not polite: ${idle0.polite}`);
            await shot(`chat-status-${w}-${theme}-idle`);

            // working, pinned at the bottom: still 44 px, the chat stays at the bottom and its height does not change
            await setWorking(true); await add('step', 4);
            const work = await bar(); fixed('working', work);
            if (work.state !== 'working' || !/^Working/.test(work.text) || !/go test/.test(work.text)) problems.push(`${at}working: the line says ${JSON.stringify(work.text)} (${work.state})`);
            // The selection has only identity. Usage comes on the live list, including refreshes.
            await waitFor(`document.querySelector('.chat-status-shells')?.textContent === '2 shells'`, at + 'running shells', 8000);
            const atTime = secs => ev(`(async () => {
                const c = ${C}, st = T.state, m = await import(${S} + 'chat_status_bar.js');
                const row = { ...st.currentSession, context_pct: 62, context_window: 200000, working: true };
                st.liveSessions = [{ ...row, server: 'another-server', context_pct: 96 }, row];
                window.__realNow ||= Date.now;
                Date.now = () => Number(c.dataset.turn) + ${secs} * 1000;
                m.syncStatusBar(c, st.currentSession);
                const b = document.getElementById('chat-status-bar'), q = cls => b.querySelector('.chat-status-' + cls);
                const label = q('label'), tip = b.querySelector('#chat-status-time-tip'), lr = label.getBoundingClientRect();
                return { lineText: q('text').textContent.trim(), tipText: tip?.textContent.trim() || '', tipVisible: !!tip && !tip.hidden && tip.getClientRects().length > 0,
                    ctx: q('ctx').hidden ? '' : q('ctx').textContent, said: q('said').textContent,
                    labelCenter: { x: Math.round(lr.left + lr.width / 2), y: Math.round(lr.top + lr.height / 2) }, labelWidth: lr.width };
            })()`);
            const early = await atTime(4);
            if (/\b4 s\b/.test(early.lineText) || early.tipVisible || early.ctx !== 'ctx 62%')
                problems.push(at + 'at rest before hover/tap: ' + JSON.stringify(early));
            if (!mobile) await Input.dispatchMouseEvent({ type: 'mouseMoved', x: early.labelCenter.x, y: early.labelCenter.y });
            else { await Input.dispatchTouchEvent({ type: 'touchStart', touchPoints: [{ x: early.labelCenter.x, y: early.labelCenter.y, id: 1 }] }); await Input.dispatchTouchEvent({ type: 'touchEnd', touchPoints: [] }); }
            await ev(frames);
            const start = await atTime(5), timed = await atTime(21);
            if (!start.tipVisible || start.tipText !== '5 s · 4 steps' || !timed.tipVisible || timed.tipText !== '21 s · 4 steps' || /\b21 s\b/.test(timed.lineText) || timed.ctx !== 'ctx 62%' || timed.said !== early.said)
                problems.push(at + 'time tooltip or context ' + JSON.stringify({ early, start, timed }));
            if (SHOTS) {
                const clip = await ev(`(() => { const r = document.getElementById('chat-status-bar').getBoundingClientRect(); return { x:r.x, y:Math.max(0, r.y - 36), width:r.width, height:r.height + 36, scale:2 }; })()`);
                fs.writeFileSync(`${SHOTS}/line-${w}-${theme}.png`, Buffer.from((await Page.captureScreenshot({format:'png', clip})).data, 'base64'));
            }
            if (!mobile) await Input.dispatchMouseEvent({ type: 'mouseMoved', x: 5, y: 5 });
            else { await Input.dispatchTouchEvent({ type: 'touchStart', touchPoints: [{ x: 5, y: 5, id: 1 }] }); await Input.dispatchTouchEvent({ type: 'touchEnd', touchPoints: [] }); }
            await ev(frames);
            const long = await ev(`(() => {
                const b = document.getElementById('chat-status-bar'), step = b.querySelector('.chat-status-step'), label = b.querySelector('.chat-status-label');
                const original = step.textContent;
                step.textContent = original.repeat(50);
                const clip = [step, step.parentElement].find(el => el.scrollWidth > el.clientWidth && getComputedStyle(el).textOverflow === 'ellipsis');
                const r = label.getBoundingClientRect(), ctx = b.querySelector('.chat-status-ctx');
                const ok = !!clip && Math.abs(b.getBoundingClientRect().height - 44) <= 0.5 && r.width >= ${timed.labelWidth} - 1 && r.right <= b.querySelector('.chat-status-text').getBoundingClientRect().right + 1 &&
                    ctx.getBoundingClientRect().right <= innerWidth;
                step.textContent = original;
                return ok;
            })()`);
            if (!long) problems.push(at + 'long step does not ellipsize on one 44 px line with Working… and ctx visible');
            await restoreClock();
            if (await dist() > 2) problems.push(`${at}working, pinned: ${await dist()} px short of the bottom`);
            await shot(`chat-status-${w}-${theme}-working`);
            await setWorking(false); await add('text', 1);

            // scrolled up reading while a turn streams: the message read stays within 1 px, the line and the chat keep their heights
            await scrollToDist(1200);
            const a0 = await stamp();
            const groups0 = (await bar()).visibleGroups;
            const held = async what => { const o = await off(); if (o === null || Math.abs(o - a0) > 1) problems.push(`${at}reading, ${what}: the message being read moved ${o === null ? '(gone)' : (o - a0).toFixed(1)} px`); const b = await bar(); fixed('reading, ' + what, b); return b; };
            await setWorking(true); await held('the turn starts');
            await add('step', 1); await held('a step arrives');
            await add('step', 2); const mid = await held('more steps arrive');
            // #27805: the turn's steps show from the first one, as ONE collapsed box that only counts up; nothing is hidden while it works and appears at the end (that jumped the page)
            if (mid.visibleGroups !== groups0 + 1) problems.push(`${at}reading: the turn's steps are not one box in the chat while it works (${groups0} -> ${mid.visibleGroups})`);
            const said1 = mid.said;
            await later(31); const slow = await held('30 s pass');
            if (!/^Working…/.test(slow.text)) problems.push(`${at}30 s: the line says ${JSON.stringify(slow.text)}`);
            if (slow.said !== said1) problems.push(`${at}the screen reader was told the clock: ${JSON.stringify(said1)} -> ${JSON.stringify(slow.said)}`);
            await restoreClock();
            await rollUp(); const rolled = await held('step groups roll up');
            if (rolled.said === said1 || !/roll 2/.test(rolled.said || '')) problems.push(`${at}a new step was not said: ${JSON.stringify(rolled.said)}`);
            await shot(`chat-status-${w}-${theme}-scrolled-up`);
            await setWorking(false); const end = await held('the turn ends');
            if (end.state !== 'idle' || end.text !== '') problems.push(`${at}turn ended: the line says ${JSON.stringify(end.text)} (${end.state})`);
            await add('text', 1); await held('the reply lands');

            // a small move up while working (a trackpad's 20 px): unpinned at once, the next step does not pull the reader down
            await scrollToDist(0); await setWorking(true);
            const cr = await ev(`(() => { const r = ${C}.getBoundingClientRect(); return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) }; })()`);
            await Input.dispatchMouseEvent({ type: 'mouseWheel', x: cr.x, y: cr.y, deltaX: 0, deltaY: -20 });
            await waitFor(`${C}.scrollHeight - ${C}.scrollTop - ${C}.clientHeight >= 5`, at + 'the wheel moved the chat up', 3000); await ev(frames);
            const d0 = await dist();
            await add('step', 1); await add('text', 1);
            const d1 = await dist();
            if (d0 < 5) problems.push(`${at}the wheel did not move the chat up (${d0} px)`);
            else if (d1 < d0 - 1) { /* what arrives is below the reader: the distance can only grow */ problems.push(`${at}a small move up (${d0} px) was pulled back down to ${d1} px`); }
            else if (await ev(`T.state.autoScroll`)) problems.push(`${at}a small move up (${d0} px) left the chat pinned`);
            await setWorking(false);
            // a turn whose last thing is a reply (the usual end): the line still says the turn's steps
            const after = await bar();
            if (after.state !== 'idle' || after.text !== '') problems.push(`${at}a turn that ended with a reply: the line says ${JSON.stringify(after.text)} (${after.state}), not nothing`);
            await shot(`chat-status-${w}-${theme}-idle-after`);

            // Task #27873: at 200% text size, Working… stays unclipped and readable (bar wraps cleanly when narrow, Jump to latest clears the bar) and the hover/tap tooltip still works
            await setWorking(true);
            await atTime(21);
            await ev(`document.documentElement.style.fontSize = '32px'; true`);
            await waitFor(`(() => { const b = document.getElementById('chat-status-bar'), w = document.getElementById('capture-wrapper'); const r = b.getBoundingClientRect(), k = Math.round(r.top) + ':' + Math.round(r.height); const settled = b._r200 === k && parseInt(w.style.getPropertyValue('--chat-status-h') || '0', 10) >= Math.round(r.height) - 1; b._r200 = k; return settled; })()`, at + '200% status bar settled');
            await ev(frames);
            const t200 = await ev(`(() => {
                const b = document.getElementById('chat-status-bar'), txt = b.querySelector('.chat-status-text'), lbl = b.querySelector('.chat-status-label');
                const facts = b.querySelector('.chat-status-facts'), term = b.querySelector('.chat-status-terminal');
                const jump = document.querySelector('#chat-jump-latest .chat-jump-latest-btn');
                const tr = txt.getBoundingClientRect(), lr = lbl.getBoundingClientRect(), fr = facts.getBoundingClientRect(), mr = term.getBoundingClientRect();
                const jr = jump && !jump.hidden && jump.getClientRects().length ? jump.getBoundingClientRect() : null;
                const range = document.createRange(); range.selectNodeContents(lbl.firstChild);
                const gr = range.getBoundingClientRect();
                const cs = getComputedStyle(txt);
                const clipsX = /(hidden|clip)/.test(cs.overflowX) && (gr.right > tr.right + 1 || gr.left < tr.left - 1);
                const clipsY = /(hidden|clip)/.test(cs.overflowY) && (gr.bottom > tr.bottom + 1 || gr.top < tr.top - 1);
                const overlaps = (a, c) => !!c && Math.min(a.right, c.right) - Math.max(a.left, c.left) > 3 && Math.min(a.bottom, c.bottom) - Math.max(a.top, c.top) > 3;
                return {
                    clipsX, clipsY,
                    lblOff: lr.left < -1 || lr.right > innerWidth + 1,
                    termOff: mr.left < -1 || mr.right > innerWidth + 1,
                    overFacts: overlaps(lr, fr), overTerm: overlaps(lr, mr), overJump: overlaps(lr, jr),
                    center: { x: Math.round(lr.left + lr.width / 2), y: Math.round(lr.top + lr.height / 2) },
                };
            })()`);
            if (t200.clipsX || t200.clipsY || t200.lblOff || t200.termOff || t200.overFacts || t200.overTerm || t200.overJump)
                problems.push(at + '200% text status bar layout issue: ' + JSON.stringify(t200));
            if (!mobile) { await Input.dispatchMouseEvent({ type: 'mouseMoved', x: 5, y: 5 }); await Input.dispatchMouseEvent({ type: 'mouseMoved', x: t200.center.x, y: t200.center.y }); }
            else { await Input.dispatchTouchEvent({ type: 'touchStart', touchPoints: [{ x: t200.center.x, y: t200.center.y, id: 1 }] }); await Input.dispatchTouchEvent({ type: 'touchEnd', touchPoints: [] }); }
            await ev(frames);
            const tip200 = await ev(`(() => { const tip = document.querySelector('#chat-status-bar #chat-status-time-tip'); return { vis: !!tip && !tip.hidden && tip.getClientRects().length > 0, text: tip?.textContent.trim() || '' }; })()`);
            if (!tip200.vis || !/^21 s\b/.test(tip200.text)) problems.push(at + '200% text tooltip did not open: ' + JSON.stringify(tip200));
            if (SHOTS) {
                const clip = await ev(`(() => { const r = document.getElementById('chat-status-bar').getBoundingClientRect(); return { x: 0, y: Math.max(0, r.y - 60), width: innerWidth, height: Math.min(innerHeight - Math.max(0, r.y - 60), r.height + 68), scale: 2 }; })()`);
                fs.writeFileSync(`${SHOTS}/line-200pct-${w}-${theme}.png`, Buffer.from((await Page.captureScreenshot({ format: 'png', clip })).data, 'base64'));
            }
            if (!mobile) await Input.dispatchMouseEvent({ type: 'mouseMoved', x: 5, y: 5 });
            await restoreClock();
            await ev(`document.documentElement.style.fontSize = ''; true`);
        }
    } finally { await client.close(); }
    assert.deepEqual(problems, [], 'the chat or its status line moved:\n  ' + problems.join('\n  '));
    console.log('PASS one fixed 44 px status line under the chat; a reader keeps their place through a whole turn');
})().catch(e => { console.error(e); process.exit(1); });
