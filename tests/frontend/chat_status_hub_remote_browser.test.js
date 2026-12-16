// Task #26976: the chat's status line of an agent on a computer reached through the Hub (the page is the Hub's, cloud mode; the agent's routes go through /api/remote/<computer>). The Operator on v2.1.48:
// "Working..." did not come through from the remote computers, and the shell tracker showed nothing. A working agent of the Desktop computer shows "Working…" in the line, and its running background shell shows
// "1 shell" (the shells are read from the computer's own route, /api/remote/<computer>/api/sessions/live/<name>/background-jobs). The agent holds a task and the page's one good read of its team's
// status said task_idle (every later read fails, so that answer stays): the live row's working: true still wins. 1280 and 390 px, as the Hub serves the dashboard.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const { setupHubWorld, BASE } = require('./helpers/hub_world');
const { coralReady } = require('./helpers/wait');

const STUBS = `(() => {
    window.__hubSessionPatch = s => s.server === 'm2' ? { ...s, working: true, status: 'working', awaiting_user: false, done: false, board_project: 'qa-team' } : s;
    const prev = window.fetch; window.__jobReads = []; window.__statusReads = 0;
    window.fetch = (u, o) => {
        const p = new URL(String(u), location.href);
        if (p.pathname === '/api/remote/m2/api/board/qa-team/status') {
            const body = window.__statusReads++ ? '{}' : JSON.stringify({ agents: [{ name: 'hub-agent-2', session_id: 'hub-agent-2', availability: 'task_idle', reason: 'Agent has task but is idle' }] });
            return Promise.resolve(new Response(body, { status: window.__statusReads > 1 ? 500 : 200, headers: { 'content-type': 'application/json' } }));
        }
        if (/\\/api\\/remote\\/m2\\/api\\/sessions\\/live\\/hub-agent-2\\/background-jobs$/.test(p.pathname)) {
            window.__jobReads.push(p.pathname + p.search);
            return Promise.resolve(new Response(JSON.stringify({ jobs: [{ id: 1, command: 'sleep 600', status: 'running', started_at: new Date(Date.now() - 60000).toISOString() }], quality: 'full' }), { headers: { 'content-type': 'application/json' } }));
        }
        return prev(u, o);
    };
})()`;

async function run(width, height, mobile) {
    const { client, Page, Emulation, ev, waitFor } = await connect();
    try {
        await setupHubWorld({ client, Page, Emulation, width, height, mobile, hubFeed: true });
        await Page.addScriptToEvaluateOnNewDocument({ source: STUBS });
        await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired();
        await waitFor(`typeof window.switchNavTab === 'function' && !!window.__coralReady`, 'the dashboard');
        await coralReady(ev, 'startup', 'liveList', 'settings');
        await waitFor(`(window.__qaState ? window.__qaState.liveSessions : []).length >= 0 && !!document.querySelector('#live-sessions, #mobile-agent-list, .session-list')`, 'the list', 10000);
        await ev(`window.selectLiveSession('hub-agent-2', 'claude', 'hub-agent-2', 'm2'); true`);
        await waitFor(`!!document.getElementById('chat-status-bar')`, 'the status line');
        const mode = await ev(`JSON.parse(document.getElementById('coral-boot').textContent).mode`);
        assert.equal(mode, 'cloud', "the page is the Hub's");
        await waitFor(`(async () => { const base = window.__coralStatic || '/static/', ta = await import(base + 'team_availability.js'); return ta.getCachedAgentAvailability({ session_id: 'hub-agent-2', name: 'hub-agent-2', server: 'm2', board_project: 'qa-team' })?.availability === 'task_idle'; })()`, 'the page holds the team status that says task_idle', 8000);
        // open another agent and come back, so the line is drawn from the row and the status the page now holds
        await ev(`window.selectLiveSession('hub-agent-0', 'claude', 'hub-agent-0', 'm1'); true`);
        await ev(`window.selectLiveSession('hub-agent-2', 'claude', 'hub-agent-2', 'm2'); true`);
        const key = await ev(`(async () => { const base = window.__coralStatic || '/static/', st = (await import(base + 'state.js')).state, ss = await import(base + 'session_state.js'); return ss.deriveSessionState(st.liveSessions.find(x => x.session_id === 'hub-agent-2')); })()`);
        assert.equal(key, 'working', 'a working row is Working, whatever the older team status said');
        await waitFor(`document.querySelector('#chat-status-bar .chat-status-label')?.textContent === 'Working…'`, 'the remote agent says Working…', 8000)
            .catch(async e => { throw new Error(e.message + ' | bar: ' + await ev(`(async () => { const b = document.getElementById('chat-status-bar'), st = (await import((window.__coralStatic || '/static/') + 'state.js')).state, ss = await import((window.__coralStatic || '/static/') + 'session_state.js'); const row = (st.liveSessions || []).find(x => x.session_id === 'hub-agent-2'); return JSON.stringify({ bar: b && b.dataset.state, turn: document.getElementById('live-history-messages')?.dataset.turn, row, key: row && ss.deriveSessionState(row), cur: st.currentSession && { w: st.currentSession.working, srv: st.currentSession.server } }); })()`)); });
        await waitFor(`document.querySelector('#chat-status-bar .chat-status-shells')?.textContent === '1 shell'`, 'the remote agent shows 1 shell', 8000)
            .catch(async e => { throw new Error(e.message + ' | shells: ' + await ev(`JSON.stringify({ reads: window.__jobReads, btn: document.querySelector('#chat-status-bar .chat-status-shells')?.outerHTML })`)); });
        console.log(`chat_status_hub_remote: ok at ${width} (Working… and 1 shell on an agent of a computer, through the Hub)`);
    } finally { try { client.close(); } catch {} }
}

(async () => {
    await run(1280, 900, false);
    await run(390, 844, true);
})().catch(e => { console.error(e); process.exit(1); });
