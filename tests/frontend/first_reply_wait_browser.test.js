// The wait for a first answer (#6058, from #6050's report), on the chat's status line since task #26640 (the Operator's no-jump Option B: one fixed line under the chat, never a
// row in it): "Working" at once, quiet digits from 5 s, "Working…" still from 30 s, and the agent's terminal one click away (a 44 px target on a phone). A screen reader hears
// "Working" once, politely, and then only a change of step: never the clock (task #26640: it does not chatter). Time is moved by patching Date.now and drawing the line again, so the suite does not wait.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;
const { coralReady } = require('./helpers/wait');

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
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
            const at = async secs => ev(`(async () => { const f = window.__frw; Date.now = () => f.t0 + ${secs} * 1000; (await import((window.__coralStatic || '/static/') + 'chat_status_bar.js')).syncStatusBar(f.c, { session_id: 'frw-1' });
                const b = document.getElementById('chat-status-bar'), q = s => b.querySelector(s), t = q('.chat-status-terminal'), r = t.getBoundingClientRect();
                return { label: q('.chat-status-label').textContent, time: q('.chat-status-meta').textContent.trim(), timeAriaHidden: q('.chat-status-meta').getAttribute('aria-hidden'), timeVisible: q('.chat-status-meta').getClientRects().length > 0 && getComputedStyle(q('.chat-status-meta')).visibility === 'visible', live: q('[role="status"]').textContent, polite: q('[role="status"]').getAttribute('aria-live'),
                    state: b.dataset.state, h: Math.round(b.getBoundingClientRect().height), term: t.tagName + ':' + [...t.children].filter(e => e.getClientRects().length).map(e => e.textContent).join(''), termBox: [Math.round(r.width), Math.round(r.height)] }; })()`);
            let s = await at(1);
            assert.deepEqual([s.label, s.time, s.live, s.polite, s.state], ['Working…', '', 'Working', 'polite', 'working'], dev + ': at 1 s only the label (Working…, task #26742); one polite status: ' + JSON.stringify(s));
            s = await at(6); assert.equal(s.time, '6 s', dev + ': digits from 5 s'); assert.equal(s.timeAriaHidden, 'true', 'the digits are not read'); assert.equal(s.live, 'Working');
            s = await at(29); assert.deepEqual([s.label, s.live], ['Working…', 'Working'], dev + ': nothing new at 29 s');
            s = await at(30); assert.deepEqual([s.label, s.live, s.term], ['Working…', 'Working', 'BUTTON:Terminal'], dev + ': at 30 s still Working… (task #26742), the clock not said: ' + JSON.stringify(s));
            assert.equal(s.timeVisible, true, dev + ': the 30 s clock is visually shown while the selected chat agent waits: ' + JSON.stringify(s));
            if (mobile) assert.ok(s.termBox[0] >= 44 && s.termBox[1] >= 44, dev + ': Terminal is a 44 px target ' + JSON.stringify(s.termBox));
            s = await at(60); assert.deepEqual([s.live, s.time], ['Working', '1 min 00 s'], dev + ': the minute is shown, not said');
            s = await at(120); assert.equal(s.live, 'Working');
            assert.equal(s.h, 44, dev + ': the line is 44 px');
            // Terminal is in the tab order and opens the terminal view
            await ev(`document.querySelector('#chat-status-bar .chat-status-terminal').click(); true`);
            await waitFor(`!document.getElementById('capture-wrapper').classList.contains('chat-mode') && localStorage.getItem('coral-live-view-mode') === 'terminal'`, dev + ': Terminal opens and saves the terminal view');
            assert.equal(await ev(`document.querySelector('#chat-status-bar .chat-status-terminal').tabIndex`), 0, 'in the tab order');
            await ev(`(async () => { const f = window.__frw; const st = (await import((window.__coralStatic || '/static/') + 'state.js')).state; st.liveSessions = []; f.m.syncWorkingIndicator(f.c, { session_id: 'frw-1' }); Date.now = f.real; return true; })()`);
            await waitFor(`document.getElementById('chat-status-bar').dataset.state === 'idle'`, dev + ': the line is idle when the agent is not working', 3000);
            assert.equal(await ev(`(() => { const b = document.getElementById('chat-status-bar'); return [b.querySelector('.chat-status-label').textContent, Math.round(b.getBoundingClientRect().height), !!window.__frw.c.dataset.turn]; })()`).then(JSON.stringify), JSON.stringify(['', 44, false]), dev + ': idle, nothing said (task #26742), the same 44 px');
        }
        console.log('PASS first reply wait on the status line: digits from 5 s, Working… still at 30 s, Terminal one click away, the clock never said');
    } finally { await client.close(); }
})().catch(e => { console.error(e); process.exitCode = 1; });
