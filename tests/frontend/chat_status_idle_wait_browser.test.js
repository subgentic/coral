// Task #28729 (the Operator, v2.1.57): an agent idle at its prompt showed "Waiting · a board message" in the chat's status bar. That line came from a bare "coral-board wait" (a message wait with no
// sender, or "*"): it ends on whatever would reach the agent anyway (a mention, or any message for an orchestrator), which is how every idle agent waits, so it is not something the agent waits on.
// Such a wait says nothing; a wait on a sender, a task or a commit still says "Waiting · <what>". The status route is stubbed (the team's /status), the chat is the harness's in-page mock. 1280.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;
const { framesJs } = require('./helpers/wait');

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const S = `(window.__coralStatic || '/static/')`, C = `document.getElementById('live-history-messages')`;
    const problems = [];
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        await Emulation.setDeviceMetricsOverride({ width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
        await Page.navigate({ url: BASE }); await Page.loadEventFired(); await install();
        // the team's status, as the route answers it: the agent's row carries the wait it is parked on (window.__wait)
        await ev(`(() => { window.__wait = null; const prev = window.fetch.bind(window);
            window.fetch = (u, o) => /\\/team-w\\/status(\\?|$)/.test(String(u)) ? Promise.resolve(new Response(JSON.stringify({ agents: [{ session_id: 'sl-id', name: 'sl', subscriber_id: 'sl', availability: window.__wait ? 'waiting' : 'available', ...(window.__wait ? { waiting_on: window.__wait } : {}) }], summary: {} }), { headers: { 'content-type': 'application/json' } })) : prev(u, o);
            return true; })()`);
        await ev(`localStorage.setItem('coral-live-view-mode', 'chat'); window.__m.add('sl', 'sl', 150, { sleeping: false }); true`);
        await ev(`window.selectLiveSession('sl', 'claude', 'sl-id', 'local'); true`);
        await waitFor(`!!document.getElementById('chat-status-bar')`, 'the chat and its bar', 8000);
        const cases = [
            ['a bare wait (no sender)', { wait_type: 'message', target_id: '' }, ''],
            ['a wait on any message (*)', { wait_type: 'message', target_id: '*' }, ''],
            ['a wait on a sender', { wait_type: 'message', target_id: 'QA Reviewer 2' }, 'QA Reviewer 2'],
            ['a wait on a task', { wait_type: 'task', target_id: '42' }, 'task #42'],
            ['a wait on a commit', { wait_type: 'commit', target_id: 'a1b2c3d4e5f60718' }, 'commit a1b2c3d4e5f6'],
            ['no wait', null, ''],
        ];
        for (const [what, wait, want] of cases) {
            const got = await ev(`(async () => { window.__wait = ${JSON.stringify(wait && { id: 7, project: 'team-w', subscriber_id: 'sl', session_name: 'sl', status: 'active', reason: '', ...wait })};
                await (await import(${S} + 'team_availability.js')).refreshTeamAvailability('team-w', true);
                const st = (await import(${S} + 'state.js')).state; st.currentSession = { ...st.currentSession, board_project: 'team-w' };
                const facts = await import(${S} + 'chat_status_facts.js'), c = ${C}; delete c.dataset.turn;
                (await import(${S} + 'chat_status_bar.js')).syncStatusBar(c, st.currentSession); await ${framesJs(2)};
                const b = document.getElementById('chat-status-bar'), lab = b.querySelector('.chat-status-wait-label'), step = b.querySelector('.chat-status-step');
                return { what: facts.waitingWhat(st.currentSession), label: lab.hidden ? '' : lab.textContent, step: step.textContent, said: b.querySelector('.chat-status-said')?.textContent || '', state: b.dataset.state }; })()`);
            const line = got.label ? `${got.label}${got.step}` : got.step;
            const expect = want ? `Waiting · ${want}` : '';
            if (got.what !== want) problems.push(`${what}: waitingWhat said ${JSON.stringify(got.what)}, want ${JSON.stringify(want)}`);
            if (line !== expect) problems.push(`${what}: the bar says ${JSON.stringify(line)}, want ${JSON.stringify(expect)}`);
            if (got.said !== (want ? `Waiting: ${want}` : '')) problems.push(`${what}: the live region says ${JSON.stringify(got.said)}`);
            if (got.state !== 'idle') problems.push(`${what}: the bar is ${got.state}, not idle`);
        }
    } finally { await client.close(); }
    assert.deepEqual(problems, [], problems.join('\n'));
    console.log('chat_status_idle_wait_browser: ok');
})().catch(e => { console.error(e); process.exit(1); });
