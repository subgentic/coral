// The wait for a first answer (#6058, from #6050's report), on the chat's status line since task #26640 (the Operator's no-jump Option B: one fixed line under the chat, never a
// row in it): "Working…" at once with no clock cluttering the visible line (task #27820); elapsed time shows live in a tooltip on hover/focus (desktop) or tap (phone 390) of
// "Working…", linked via aria-describedby and dismissible with Escape. Terminal is one click away (a 44 px target on a phone). A screen reader hears "Working" once, politely,
// and then only a change of step: never the clock (task #26640: it does not chatter). Time is moved by patching Date.now and drawing the line again, so the suite does not wait.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;
const { coralReady, framesJs } = require('./helpers/wait');

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const Input = client.Input;
    const frames = framesJs(2);
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        for (const [dev, w, h, mobile] of [['desktop', 1280, 800, false], ['phone', 390, 844, true]]) {
            console.log(dev);
            await Emulation.setDeviceMetricsOverride({ width: w, height: h, deviceScaleFactor: 1, mobile });
            await Emulation.setTouchEmulationEnabled({ enabled: mobile });
            await Page.navigate({ url: BASE }); await Page.loadEventFired(); await install();
            await coralReady(ev);
            const M = `import((window.__coralStatic || '/static/') + 'pending_messages.js')`;
            await ev(`(async () => {
                const m = await ${M}; const st = (await import((window.__coralStatic || '/static/') + 'state.js')).state;
                st.liveSessions = [{ session_id: 'frw-1', name: 'frw', working: true, agent_type: 'claude' }];
                localStorage.setItem('coral-live-view-mode', 'chat');
                document.getElementById('capture-wrapper').classList.add('chat-mode');
                st.currentSession = st.liveSessions[0]; // the status switch follows the selected agent, as the real view does (#26861)
                const c = document.createElement('div'); c.id = 'frw-chat'; document.body.append(c);
                window.__frw = { m, c, real: Date.now };
                m.syncWorkingIndicator(c, { session_id: 'frw-1' }); window.__frw.t0 = Number(c.dataset.turn); return true; })()`);
            await waitFor(`!!document.getElementById('chat-status-bar')`, dev + ': the status line', 5000);
            // Keep the synthetic bar in the phone viewport for real touch taps
            await ev(`document.getElementById('chat-status-bar').style.cssText = 'position:fixed;left:0;right:0;bottom:48px;z-index:9999;'; true`);
            const at = async secs => ev(`(async () => { const f = window.__frw; Date.now = () => f.t0 + ${secs} * 1000; (await import((window.__coralStatic || '/static/') + 'chat_status_bar.js')).syncStatusBar(f.c, { session_id: 'frw-1' });
                const b = document.getElementById('chat-status-bar'), q = s => b.querySelector(s), lbl = q('.chat-status-label'), tip = q('#chat-status-time-tip'), t = q('.chat-status-terminal'), r = t.getBoundingClientRect(), lr = lbl.getBoundingClientRect();
                return { label: lbl.textContent, labelTag: lbl.tagName, labelBox: [Math.round(lr.width), Math.round(lr.height)], labelCenter: { x: Math.round(lr.left + lr.width / 2), y: Math.round(lr.top + lr.height / 2) },
                    describedBy: lbl.getAttribute('aria-describedby'), barText: q('.chat-status-text').textContent.trim(),
                    tipRole: tip?.getAttribute('role') || null, tipText: tip?.textContent.trim() || '', tipVisible: !!tip && !tip.hidden && tip.getClientRects().length > 0,
                    live: q('[role="status"]').textContent, polite: q('[role="status"]').getAttribute('aria-live'),
                    state: b.dataset.state, h: Math.round(b.getBoundingClientRect().height), term: t.tagName + ':' + [...t.children].filter(e => e.getClientRects().length).map(e => e.textContent).join(''), termBox: [Math.round(r.width), Math.round(r.height)] }; })()`);
            let s = await at(1);
            assert.deepEqual([s.label, s.barText, s.live, s.polite, s.state, s.tipVisible], ['Working…', 'Working…', 'Working', 'polite', 'working', false], dev + ': at 1 s only Working… on the line, tooltip hidden at rest: ' + JSON.stringify(s));
            assert.equal(s.labelTag, 'BUTTON', dev + ': Working… is a focusable button for hover/focus/tap tooltip');
            assert.equal(s.describedBy, 'chat-status-time-tip', dev + ': Working… references the tooltip via aria-describedby');
            assert.equal(s.tipRole, 'tooltip', dev + ': time tooltip has role=tooltip');
            if (mobile) assert.ok(s.labelBox[0] >= 44 && s.labelBox[1] >= 44, dev + ': Working… is a 44 px tap target ' + JSON.stringify(s.labelBox));

            // Open the tooltip (hover on desktop, tap on phone) and confirm live elapsed time updates while open
            s = await at(6);
            assert.equal(s.barText, 'Working…', dev + ': elapsed time is not on the visible bar at 6 s');
            assert.equal(s.tipVisible, false, dev + ': tooltip stays hidden until hover/focus/tap');
            if (!mobile) {
                await Input.dispatchMouseEvent({ type: 'mouseMoved', x: s.labelCenter.x, y: s.labelCenter.y });
            } else {
                await Input.dispatchTouchEvent({ type: 'touchStart', touchPoints: [{ x: s.labelCenter.x, y: s.labelCenter.y, id: 1 }] });
                await Input.dispatchTouchEvent({ type: 'touchEnd', touchPoints: [] });
            }
            await ev(frames);
            s = await at(6);
            assert.equal(s.tipVisible, true, dev + ': tooltip opens on ' + (mobile ? 'tap' : 'hover'));
            assert.equal(s.tipText, '6 s', dev + ': tooltip shows 6 s');
            assert.equal(s.live, 'Working', dev + ': screen reader live region does not chatter the clock');

            s = await at(29); assert.deepEqual([s.label, s.barText, s.live, s.tipVisible, s.tipText], ['Working…', 'Working…', 'Working', true, '29 s'], dev + ': live update to 29 s while open');
            s = await at(30); assert.deepEqual([s.label, s.barText, s.live, s.term, s.tipVisible, s.tipText], ['Working…', 'Working…', 'Working', 'BUTTON:Terminal', true, '30 s'], dev + ': live update to 30 s while open');
            if (mobile) assert.ok(s.termBox[0] >= 44 && s.termBox[1] >= 44, dev + ': Terminal is a 44 px target ' + JSON.stringify(s.termBox));
            s = await at(60); assert.deepEqual([s.live, s.tipVisible, s.tipText], ['Working', true, '1 min 00 s'], dev + ': live update to 1 min 00 s, not said');
            s = await at(120); assert.equal(s.live, 'Working'); assert.equal(s.tipText, '2 min 00 s');
            assert.equal(s.h, 44, dev + ': the line stays 44 px with tooltip open');

            // Close tooltip: mouse leave on desktop, tap again on phone; also verify keyboard focus + Escape on desktop
            if (!mobile) {
                await Input.dispatchMouseEvent({ type: 'mouseMoved', x: 5, y: 5 }); await ev(frames);
                s = await at(120); assert.equal(s.tipVisible, false, dev + ': tooltip closes when pointer leaves');
                await ev(`document.querySelector('#chat-status-bar .chat-status-label').focus(); true`); await ev(frames);
                s = await at(90); assert.equal(s.tipVisible, true, dev + ': tooltip opens on keyboard focus'); assert.equal(s.tipText, '1 min 30 s');
                await Input.dispatchKeyEvent({ type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
                await Input.dispatchKeyEvent({ type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
                await ev(frames);
                s = await at(90); assert.equal(s.tipVisible, false, dev + ': Escape dismisses tooltip');
                assert.equal(await ev(`document.activeElement === document.querySelector('#chat-status-bar .chat-status-label')`), true, dev + ': Escape keeps focus on Working…');
            } else {
                await Input.dispatchTouchEvent({ type: 'touchStart', touchPoints: [{ x: s.labelCenter.x, y: s.labelCenter.y, id: 1 }] });
                await Input.dispatchTouchEvent({ type: 'touchEnd', touchPoints: [] });
                await ev(frames);
                s = await at(120); assert.equal(s.tipVisible, false, dev + ': second tap closes tooltip on phone');
            }
            // Terminal is in the tab order and opens the terminal view
            await ev(`document.querySelector('#chat-status-bar .chat-status-terminal').click(); true`);
            await waitFor(`!document.getElementById('capture-wrapper').classList.contains('chat-mode') && localStorage.getItem('coral-live-view-mode') === 'terminal'`, dev + ': Terminal opens and saves the terminal view');
            assert.equal(await ev(`document.querySelector('#chat-status-bar .chat-status-terminal').tabIndex`), 0, 'in the tab order');
            await ev(`(async () => { const f = window.__frw; const st = (await import((window.__coralStatic || '/static/') + 'state.js')).state; st.liveSessions = []; f.m.syncWorkingIndicator(f.c, { session_id: 'frw-1' }); Date.now = f.real; return true; })()`);
            await waitFor(`document.getElementById('chat-status-bar').dataset.state === 'idle'`, dev + ': the line is idle when the agent is not working', 3000);
            assert.equal(await ev(`(() => { const b = document.getElementById('chat-status-bar'); return [b.querySelector('.chat-status-label').textContent, b.querySelector('#chat-status-time-tip')?.hidden, Math.round(b.getBoundingClientRect().height), !!window.__frw.c.dataset.turn]; })()`).then(JSON.stringify), JSON.stringify(['', true, 44, false]), dev + ': idle, nothing said (task #26742), tooltip hidden, the same 44 px');
        }
        console.log('PASS first reply wait on the status line: elapsed time live in hover/focus/tap tooltip, not on the visible bar; Terminal one click away; clock never said');
    } finally { await client.close(); }
})().catch(e => { console.error(e); process.exitCode = 1; });
