// An agent whose CLI exited (#6058, from #6050's report): the server says so with sleep_reason "agent_exited" (the reconciler saw the pane at a plain shell). The sidebar row stays in view with the text "Ended" (not folded into
// "N sleeping agents"), the state label is "Ended", and the composer says "<name> stopped before answering" when a message of the person's is still waiting ("has ended" otherwise), once, with Restart.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;

(async () => {
    const { client, Page, ev, PRELOAD, install } = await connect();
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        await Page.navigate({ url: BASE }); await Page.loadEventFired(); await install();
        await ev(`localStorage.setItem('coral-live-view-mode', 'chat'); true`);
        await ev(`(() => {
            window.__m.add('ended-a', 'E', 3, { sleeping: true, sleep_reason: 'agent_exited' });
            window.__m.add('nap-b', 'N', 3, { sleeping: true });
            window.__m.add('arch-c', 'A', 3, { archived: true, sleep_reason: 'agent_exited' });
            window.T.render.renderLiveSessions(window.T.state.liveSessions); return true; })()`);
        const rows = await ev(`(() => { const r = id => document.querySelector('.session-group-item[data-session-id="' + id + '"]');
            const info = id => { const e = r(id); return e ? { chip: (e.querySelector('.terminal-gone-chip') || {}).textContent || '', aria: (e.querySelector('.terminal-gone-chip') || document.body).getAttribute('aria-label'), title: (e.querySelector('.terminal-gone-chip') || {}).title || '' } : null; };
            return { ended: info('ended-a-id'), nap: info('nap-b-id'), arch: info('arch-c-id') }; })()`);
        assert.ok(rows.ended, 'the ended agent is in view, not folded into the sleeping row: ' + JSON.stringify(rows));
        assert.equal(rows.ended.chip, 'Ended'); assert.equal(rows.ended.aria, 'Ended. Restart', 'the chip is named for what it does'); assert.match(rows.ended.title, /program exited.*Restart starts it again/);
        assert.ok(rows.nap && rows.nap.chip === '', 'a plain sleeping agent is a normal row since #10062, with no Ended or Terminal gone chip: ' + JSON.stringify(rows.nap));
        assert.equal(!!(rows.arch && rows.arch.chip), false, 'an archived agent is just archived');
        const label = await ev(`(async () => { const r = await import((window.__coralStatic||'/static/') + 'render.js'); const s = id => window.T.state.liveSessions.find(x => x.session_id === id);
            return { ended: r.sessionStateInfo(s('ended-a-id')), nap: r.sessionStateInfo(s('nap-b-id')) }; })()`);
        assert.deepEqual([label.ended.key, label.ended.label, label.ended.pill, label.nap.label], ['sleeping', 'Ended', 'Ended', 'Sleeping'], 'still asleep (counts and filters unchanged), and the word is Ended');
        const composer = id => ev(`(async () => { window.selectLiveSession('ended-a', 'claude', '${id}', 'local'); await window.__coralReady.agentSelected('${id}');
            const bar = document.getElementById('sleeping-composer'); const t = document.getElementById('sleeping-composer-text');
            return { shown: !bar.hidden, role: bar.getAttribute('role'), text: t.textContent, restart: !document.getElementById('sleeping-restart-btn').hidden, tab: document.getElementById('sleeping-restart-btn').tabIndex }; })()`);
        let c = await composer('ended-a-id');
        assert.deepEqual([c.shown, c.role, c.restart, c.tab], [true, null, true, 0], 'the bar carries no live role of its own (its buttons would be read with it): the state is said by the agent-state status (#6213)');
        assert.match(c.text, /has ended$/, 'no message waiting: just that it ended: ' + c.text);
        await ev(`(window.T.state.lastSendAt ||= new Map()).set('ended-a-id', Date.now()); window.T.render.renderLiveSessions(window.T.state.liveSessions); true`);
        c = await composer('ended-a-id');
        assert.match(c.text, /has ended$/, 'a message was sent and nothing came back: it still says who has ended, by the name the row shows, not the folder (#10439): ' + c.text);
        assert.doesNotMatch(c.text, /stopped before answering/, 'the bar says it has ended');
        assert.match(await ev(`document.getElementById('sleeping-composer-hint').textContent`), /^Wake continues the conversation\. Restart starts a fresh conversation; the instructions are sent again\./, 'one line on what Wake and Restart each do');
        // the message it never answered stays, marked; the Working clock stops, and does not come back with Wake
        await ev(`(async () => { const m = await import((window.__coralStatic || '/static/') + 'pending_messages.js'); m.addPendingMessage('ended-a-id', 'please answer me', Date.now() - 5000); return true; })()`);
        c = await composer('ended-a-id');
        await new Promise(r => setTimeout(r, 600)); // sleep-ok: the ended bar hands its message over to the chat
        const kept = await ev(`(() => { const g = document.querySelector('#live-history-messages > .pending-messages.pending-unanswered'); return { text: g ? g.textContent : null, label: g ? (g.querySelector('.pending-label') || {}).textContent : null, working: !!document.querySelector('#live-history-messages[data-turn]') || document.getElementById('chat-status-bar')?.dataset.state === 'working', clock: window.T.state.lastSendAt.has('ended-a-id'), sent: !!document.querySelector('#live-history-messages > .pending-messages.pending-sent') }; })()`);
        assert.ok(kept.text && /please answer me/.test(kept.text), 'the unanswered message stays in the chat: ' + JSON.stringify(kept));
        assert.equal(kept.label, 'Not answered', 'marked Not answered');
        assert.deepEqual([kept.working, kept.clock, kept.sent], [false, false, false], 'no Working line, no clock, not claimed as Sent');
        await ev(`(() => { const r = window.T.state.liveSessions.find(s => s.session_id === 'ended-a-id'); r.sleeping = false; delete r.sleep_reason; window.T.render.renderLiveSessions(window.T.state.liveSessions); return true; })()`);
        await new Promise(r => setTimeout(r, 400)); // sleep-ok: the woken agent's chat is drawn
        assert.equal(await ev(`!!document.querySelector('#live-history-messages[data-turn]') || document.getElementById('chat-status-bar')?.dataset.state === 'working'`), false, 'after Wake there is no stale Working line (the chat status line, task #26640)');
        assert.equal(await ev(`!!document.querySelector('#live-history-messages > .pending-messages.pending-unanswered')`), true, 'the unanswered message is still marked after Wake');
        assert.equal(await ev(`(() => { const t = document.getElementById('sleeping-composer-text'); let n = 0; new MutationObserver(m => { n += m.length; }).observe(t, { childList: true, characterData: true, subtree: true }); window.__endedMuts = () => n; return true; })()`), true);
        await ev(`window.T.render.renderLiveSessions(window.T.state.liveSessions); true`); await new Promise(r => setTimeout(r, 1500)); // sleep-ok: two refreshes with nothing to change
        assert.equal(await ev(`window.__endedMuts()`), 0, 'the line is written once: a refresh with the same words rewrites nothing');
        // A message that did not go because the CLI had exited (the server marked the agent Ended and says agent_exited): the composer names who stopped, keeps the draft and offers Restart.
        await ev(`window.__m.add('live-x', 'X', 3, {}); window.T.render.renderLiveSessions(window.T.state.liveSessions); true`);
        const err = await ev(`(async () => { window.selectLiveSession('live-x', 'claude', 'live-x-id', 'local'); await window.__coralReady.agentSelected('live-x-id');
            const i = document.getElementById('command-input'); i.value = 'please answer'; i.dispatchEvent(new Event('input', { bubbles: true }));
            const m = await import((window.__coralStatic || '/static/') + 'terminal_gone.js'); m.reportSendError({ name: 'live-x', display_name: 'Xavier' }, 'The agent did not confirm your message.', 'not_confirmed', true);
            const e = document.getElementById('composer-error');
            return { hidden: e.hidden, text: e.querySelector('.composer-error-text').textContent, restart: !e.querySelector('.composer-error-restart').hidden, draft: i.value }; })()`);
        assert.equal(err.hidden, false); assert.match(err.text, /^Xavier stopped before answering/); assert.equal(err.restart, true, 'with Restart'); assert.equal(err.draft, 'please answer', 'the draft is kept');
        console.log('PASS agent ended: the row says Ended, the composer says it once with Restart');
    } finally { await client.close(); }
})().catch(e => { console.error(e); process.exit(1); });
