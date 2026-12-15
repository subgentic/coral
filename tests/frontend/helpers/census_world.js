'use strict';
// The data the screens that are empty on a fresh server need, shared by the touch-target census (phone) and the contrast census (desktop): a History chat, workflows with a run, scheduled jobs
// (the paths the dashboard's own suites stub), and httpJson against the isolated server.
const BASE = require('../test_base').BASE;
// Data for the screens that are empty on a fresh server: a History chat, a workflow with a run, a scheduled job (the paths the dashboard's own suites stub).
const WF = { id: 7, name: 'Nightly build', description: 'Builds nightly', enabled: true, steps: [{ name: 's1', type: 'shell', command: 'echo hi' }] };
const WF2 = { id: 8, name: 'Weekly report', description: 'Weekly', enabled: true, steps: [{ name: 's1', type: 'shell', command: 'echo hi' }] }, WF3 = { id: 9, name: 'Release check', description: 'Release', enabled: false, steps: [{ name: 's1', type: 'shell', command: 'echo hi' }] };
const RUN = { id: 31, workflow_id: 7, workflow_name: 'Nightly build', status: 'failed', trigger_type: 'manual', started_at: '2026-10-15T10:00:00Z', finished_at: '2026-10-15T10:01:00Z',
    steps: [{ index: 0, name: 'Install', type: 'shell', status: 'completed', exit_code: 0, output_tail: 'added 214 packages', files: ['stdout.txt'], started_at: '2026-10-15T10:00:00Z', finished_at: '2026-10-15T10:00:20Z' },
        { index: 1, name: 'Test', type: 'shell', status: 'failed', exit_code: 3, output_tail: 'boom', error_tail: 'npm ERR! Test failed\nnpm ERR! exit code 3', files: ['stdout.txt', 'stderr.txt'], started_at: '2026-10-15T10:00:20Z', finished_at: '2026-10-15T10:01:00Z' },
        { index: 2, name: 'Review', type: 'agent', status: 'skipped' }] };
// A run that passed, with an agent step that has its conversation (a "View agent" link) and files: the run page when nothing went wrong (#6639).
const RUN_OK = { id: 32, workflow_id: 7, workflow_name: 'Nightly build', status: 'completed', trigger_type: 'schedule', started_at: '2026-10-16T10:00:00Z', finished_at: '2026-10-16T10:02:00Z',
    steps: [{ index: 0, name: 'Install', type: 'shell', status: 'completed', exit_code: 0, output_tail: 'added 214 packages', files: ['stdout.txt'], started_at: '2026-10-16T10:00:00Z', finished_at: '2026-10-16T10:00:20Z' },
        { index: 1, name: 'Review', type: 'agent', status: 'completed', session_id: 'census-run-agent', session_name: 'census-run-agent', files: ['summary.md'], started_at: '2026-10-16T10:00:20Z', finished_at: '2026-10-16T10:02:00Z' }] };
// A run that is still going: the page re-reads it every few seconds (#6639).
const RUN_LIVE = { id: 34, workflow_id: 7, workflow_name: 'Nightly build', status: 'running', trigger_type: 'manual', started_at: '2026-10-17T10:00:00Z',
    steps: [{ index: 0, name: 'Install', type: 'shell', status: 'completed', exit_code: 0, output_tail: 'added 214 packages', started_at: '2026-10-17T10:00:00Z', finished_at: '2026-10-17T10:00:20Z' },
        { index: 1, name: 'Test', type: 'shell', status: 'running', output_tail: 'running 12 of 40', started_at: '2026-10-17T10:00:20Z' }] };
// A verified update that is ready to install, with two agents the relaunch would restart (#6315): what GET /api/system/update answers once the scene sets window.__updStatus.
const UPDATE_STAGED = { enabled: true, relaunch_available: true, installed: '1.4.159', state: 'staged', staged: { version: '1.4.160', staged_at: '2026-10-23T03:00:00Z', days_ready: 0, verified: true, source: 'subgentic/coral' },
    relaunch: { available: true, reason: '', hub_allowed: false, tmux_agents_restart: false, ack: 'ack-1', restarts: [{ session_id: 'census-r1', name: 'release-agent', state: 'working', resumes: true }, { session_id: 'census-r2', name: 'docs-agent', state: 'waiting', resumes: false }] },
    last_result: null, checked_at: '2026-10-23T03:05:00Z', auto: true };
// This computer linked to a Coral Hub (the sentence under the relaunch switch, #6306, is only there then): what GET /api/cloud/status answers once the scene sets window.__cloudStatus.
// Not connected yet, and waiting for the approval with a code on screen (#6579): what GET /api/cloud/status answers once the scene sets window.__cloudStatus.
const CLOUD_IDLE = { state: 'idle', configured: true, hub_url: 'https://hub.example.invalid', url: 'https://hub.example.invalid', max_mode: 'view', max_mode_saved: false };
const CLOUD_WAITING = { state: 'enrolling', configured: true, hub_url: 'https://hub.example.invalid', url: 'https://hub.example.invalid', user_code: 'WXYZ-1234', verification_url: 'https://hub.example.invalid/connect?code=WXYZ-1234', max_mode: 'view', max_mode_saved: true };
const CLOUD_LINKED = { state: 'connected', configured: true, url: 'https://hub.example.invalid', max_mode: 'launch', mode: 'launch', hub_relaunch_updates: true, hub_relaunch_available: true, allow_hub_auto_accept: true, redact_tokens: true, hub_cross_team_settings: true };
// Analytics with something in it (#6432): the Cost view's summary, tables, chart, teams, branches and call metrics, so the screen is walked, measured and listened to with data, not as "No data".
const TOKEN_USAGE = { totals: { input_tokens: 12400, output_tokens: 2100, cache_read_tokens: 800, cache_write_tokens: 300, num_sessions: 5, cost_usd: 6.4 },
    by_agent_type: [{ agent_type: 'claude', num_sessions: 4, input_tokens: 12000, output_tokens: 2000, cache_read_tokens: 800, cache_write_tokens: 300, cost_usd: 6.1 }, { agent_type: 'codex', num_sessions: 1, input_tokens: 400, output_tokens: 100, cache_read_tokens: 0, cache_write_tokens: 0, cost_usd: 0.3 }],
    by_model: [{ model: 'claude-opus-5-5', agent_type: 'claude', num_sessions: 3, input_tokens: 9000, output_tokens: 1500, cache_read_tokens: 800, cache_write_tokens: 300, cost_usd: 5.0 }, { model: 'claude-sonnet-5-5', agent_type: 'claude', num_sessions: 1, input_tokens: 3000, output_tokens: 500, cache_read_tokens: 0, cache_write_tokens: 0, cost_usd: 1.1 }, { model: 'gpt-5', agent_type: 'codex', num_sessions: 1, input_tokens: 400, output_tokens: 100, cache_read_tokens: 0, cache_write_tokens: 0, cost_usd: 0.3 }],
    by_thinking: [{ agent_type: 'claude', model: 'claude-opus-5-5', thinking: 'high', input_tokens: 6000, output_tokens: 900, cache_read_tokens: 0, cache_write_tokens: 0, thinking_tokens: 4000, cost_usd: 3.0, num_calls: 9 }, { agent_type: 'claude', model: 'claude-sonnet-5-5', thinking: 'low', input_tokens: 3000, output_tokens: 500, cache_read_tokens: 0, cache_write_tokens: 0, thinking_tokens: 0, cost_usd: 1.1, num_calls: 4 }],
    by_agent: [{ session_id: 'cost-a1', agent_name: 'Frontend Dev', board_name: 'checkout-redesign', folder: 'shop-app', requests: 12, input_tokens: 5000, output_tokens: 700, cache_read_tokens: 0, cache_write_tokens: 0, cost_usd: 3.2, first_seen: '2026-10-22T00:00:00Z', last_seen: '2026-10-22T01:00:00Z' }, { session_id: 'cost-a2', agent_name: 'QA Engineer', board_name: 'checkout-redesign', folder: 'shop-app', requests: 4, input_tokens: 900, output_tokens: 90, cache_read_tokens: 0, cache_write_tokens: 0, cost_usd: 0.6, first_seen: '2026-10-22T00:00:00Z', last_seen: '2026-10-22T00:30:00Z' }] };
// The buckets add up to the totals' cost_usd (6.4), as the server's do: the line ends at the Total cost tile's figure (#7719).
const TOKEN_TIMESERIES = { buckets: (() => { let run = 0; return [0, 1, 2, 3, 4, 5].map(i => { const cost = 0.5 + i * 0.2 + (i === 5 ? 0.4 : 0); run += cost; return { bucket: `2026-10-22T0${i}:00:00Z`, timestamp: `2026-10-22T0${i}:00:00Z`, input_tokens: 1000 + i * 300, output_tokens: 200 + i * 40, cache_read_tokens: 100, cache_write_tokens: 50, num_requests: 3 + i, cost_usd: cost, cumulative_cost: Math.round(run * 100) / 100 }; }); })() };
const TOKEN_TEAMS = { teams: [{ board_name: 'checkout-redesign', num_agents: 4, input_tokens: 9000, output_tokens: 1000, cache_read_tokens: 0, cache_write_tokens: 0, cost_usd: 4.5 }, { board_name: 'docs-sprint', num_agents: 2, input_tokens: 900, output_tokens: 90, cache_read_tokens: 0, cache_write_tokens: 0, cost_usd: 0.9 }] };
const TOKEN_BRANCHES = { branches: [{ repo_name: 'shop-app', branch: 'main', board_name: 'checkout-redesign', pr_number: 0, num_agents: 4, input_tokens: 9000, output_tokens: 1000, cache_read_tokens: 0, cache_write_tokens: 0, cost_usd: 4.5 }, { repo_name: 'shop-app', branch: 'fix/address-step', board_name: 'docs-sprint', pr_number: 12, num_agents: 2, input_tokens: 900, output_tokens: 90, cache_read_tokens: 0, cache_write_tokens: 0, cost_usd: 0.9 }] };
const CALL_METRICS = { rows: [{ operation: 'POST /api/sessions/live/send', type: 'http', agent: 'Frontend Dev', team: 'checkout-redesign', calls: 14, errors: 1, avg_ms: 220 }, { operation: 'GET /api/board/messages', type: 'http', agent: 'QA Engineer', team: 'checkout-redesign', calls: 40, errors: 0, avg_ms: 35 }] };
const JOB = { id: 5, name: 'Hourly job', cron_expr: '0 * * * *', enabled: true, agent_type: 'claude', prompt: 'p', repo_path: '/tmp', consecutive_failures: 0 };
const JOB2 = { ...JOB, id: 6, name: 'Daily job', cron_expr: '0 9 * * *' }, JOB3 = { ...JOB, id: 7, name: 'Weekly job', cron_expr: '0 9 * * 1', enabled: false };
const DATA_WORLD = `(() => {
    const inner = window.fetch;
    const json = b => Promise.resolve(new Response(JSON.stringify(b), { headers: { 'content-type': 'application/json' } }));
    // the chat's Working row has been working for 10 s, always: it shows its quiet digits ("· 10 s", from 5 s) and never the 30 s "Still
    // working" line. It counts from the send, and the stand-in agent works for the whole suite, so what a scene showed depended on how fast
    // the suite got there (#416).
    setInterval(() => { for (const c of document.querySelectorAll('#live-history-messages[data-turn]')) c.dataset.turn = String(Date.now() - 10000); }, 250); // interval-ok: holds the chat's turn (its status line, task #26640) at 10 s for the page's life
    window.fetch = (url, opts = {}) => {
        const u = String(url && url.url || url).replace(/^https?:\\/\\/[^/]+/, ''), path = u.split('?')[0], m = (opts.method || 'GET').toUpperCase();
        const CHANGED = { files: [{ filepath: 'src/main.go', status: 'M' }, { filepath: 'docs/README.md', status: '??' }], is_git: true };
        // the same two files for the list's other read too (#13784): the panel's watch and every follow-up read POST /files/refresh, which went to the real server, so the list swapped to the folder's real file at a moment that depended on load
        if (m === 'POST' && /^\\/api\\/sessions\\/live\\/[^/]+\\/files\\/refresh$/.test(path)) return json(CHANGED);
        if (m === 'GET') {
            // Every agent CLI is installed, runs and is signed in. The server would run the test machine's own CLI for this (its --version, and with
            // signin=1 its sign-in status command, up to 6 s): a census never runs a real CLI, and what a scene showed no longer depends on the
            // machine or on which scene the answer landed in (#416).
            if (path === '/api/system/cli-check') {
                const type = new URLSearchParams(u.split('?')[1] || '').get('type') || 'claude';
                return json({ found: true, status: 'available', probe: 'ok', path: '/usr/local/bin/' + type, version: '1.0.0', agent_type: type, ...(/[?&]signin=1(&|$)/.test(u) ? { signed_in: true } : {}) });
            }
            // the agent's changed files: two, on every OS (the Files panel's rows must each name their buttons, which one row cannot show; #6152)
            if (/^\\/api\\/sessions\\/live\\/[^/]+\\/files$/.test(path)) return json(CHANGED);
            if (path === '/api/workflows') return json({ workflows: [${JSON.stringify(WF)}, ${JSON.stringify(WF2)}, ${JSON.stringify(WF3)}] });
            if (path === '/api/workflows/7') return json(${JSON.stringify(WF)});
            if (/^\\/api\\/workflows\\/7\\/runs/.test(path)) return json({ runs: [${JSON.stringify(RUN)}, ${JSON.stringify(RUN_OK)}] });
            if (path === '/api/workflows/runs/31') return json(${JSON.stringify(RUN)});
            if (path === '/api/workflows/runs/32') return json(${JSON.stringify(RUN_OK)});
            if (path === '/api/workflows/runs/34') return json(${JSON.stringify(RUN_LIVE)});
            if (path === '/api/scheduled/jobs') return json({ jobs: [${JSON.stringify(JOB)}, ${JSON.stringify(JOB2)}, ${JSON.stringify(JOB3)}] });
            if (path === '/api/scheduled/jobs/5') return json(${JSON.stringify(JOB)});
            if (/^\\/api\\/scheduled\\/jobs\\/5\\/runs/.test(path)) return json({ runs: [] });
            if (path === '/api/sessions/history') return json({ sessions: [{ session_id: 'census-chat', title: 'Release notes chat', source_type: 'claude' }, { session_id: 'census-chat-2', title: 'Build fix chat', source_type: 'claude' }, { session_id: 'census-chat-3', title: 'Planning chat', source_type: 'codex' }], total: 3, page: 1, page_size: 50 });
            if (path === '/api/cloud/status' && window.__cloudStatus) return json(window.__cloudStatus);
            if (path === '/api/token-usage/summary') return json(${JSON.stringify(TOKEN_USAGE)});
            if (path === '/api/token-usage/timeseries') return json(${JSON.stringify(TOKEN_TIMESERIES)});
            if (path === '/api/token-usage/by-team') return json(${JSON.stringify(TOKEN_TEAMS)});
            if (path === '/api/token-usage/by-branch') return json(${JSON.stringify(TOKEN_BRANCHES)});
            if (path === '/api/call-metrics/summary') return json(${JSON.stringify(CALL_METRICS)});
            if (path === '/api/system/update') return json(window.__updStatus || { enabled: false });
            if (path === '/api/sessions/history/search' && /[?&]q=zzz/.test(u)) return json({ status: 'complete', results: [] });
            if (path === '/api/sessions/history/search') return json({ status: 'complete', results: [{ session_id: 'census-chat', type: 'agent', hits: [{ role: 'user', excerpt: 'Please check the release notes', locator: { session_id: 'census-chat', message_index: 0 } }, { role: 'assistant', excerpt: 'The release notes are ready', locator: { session_id: 'census-chat', message_index: 1 } }] }, { session_id: 'census-chat-2', type: 'agent', hits: [{ role: 'user', excerpt: 'Fix the build before the release', locator: { session_id: 'census-chat-2', message_index: 0 } }] }] });
            if (path === '/api/sessions/history/census-chat') return json({ agent_type: 'claude', messages: [{ type: 'user', content: 'hello' }, { type: 'assistant', text: 'Hi there.' }], total: 2, start: 0 });
            if (path === '/api/sessions/history/census-chat/notes') return json({ notes_md: 'A note' });
            if (path === '/api/sessions/history/census-chat/git') return json({ commits: [] });
            if (/^\\/api\\/sessions\\/history\\/census-chat\\/(tags|events|tasks|agent-notes|files)$/.test(path) || path === '/api/tags') return json([]);
        }
        // A send to the census's stand-in agent is answered at once (it was inside the GET branch above, where a POST never reached it). The real server holds it until the CLI's input box is up (the stand-in has none) and refuses it after ten seconds, "The agent isn't ready for messages yet", which put a composer error in the middle of whichever scene was on screen then.
        if (m === 'POST' && /^\\/api\\/sessions\\/live\\/[^/]+\\/send$/.test(path)) return json({ status: 'sent' });
        return inner(url, opts);
    };
})();`;
async function httpJson(method, p, body) { const r = await fetch(BASE + p, { method, headers: { 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) }); let data = null; try { data = await r.json(); } catch { /* no body */ } return { status: r.status, data }; }

// A census's scratch folder is the stand-in agent's working directory. Coral's kill returns before the pane's process has let go of it, and Windows will not remove a folder a process is still in
// (EBUSY, 3 of the last 10 windows-tests runs, #20965). So the folder is removed once the session is gone from the live list; a folder that is still held after that is left to the temp folder's own cleanup, it is not what the census checks.
async function removeScratchWhenFree(fs, dir, sid) {
    for (const end = Date.now() + 10000; Date.now() < end;) {
        const live = (await httpJson('GET', '/api/sessions/live').catch(() => null))?.data;
        if (!Array.isArray(live) || !live.some(x => x && x.session_id === sid)) break;
        await new Promise(r => setTimeout(r, 100));
    }
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch (e) { if (e.code !== 'EBUSY' && e.code !== 'EPERM') throw e; }
}

// What only the censuses' world adds (#417), installed after the harness's PRELOAD (which makes window.__m):
//   - the live list is the census's own. The harness serves GET /api/sessions/live from its mocked agents and detaches the feed in install(), but a feed
//     message that landed before install() still carried the server's list: a coral_diff with the stand-in agent added it next to the mocked rows, and
//     install() reloads the list only when a mocked row is missing, so the stand-in's row (a group of its own) stayed for the whole walk in 1 run of 3
//     (+3 stops in 4 keyboard scenes). Every feed message that carries the list now carries the mocked agents' list, from the first one; the rest of the
//     message (machine health, goals, artifacts) is as the server sent it.
//   - the pane's size as the server last reported it on the terminal socket (window.__qaPaneSize), for terminalAtWindowSize.
const CENSUS_LIVE = `(() => {
    const Real = window.WebSocket;
    if (!Real || Real.__census) return;
    function W(u, p) {
        const ws = p === undefined ? new Real(u) : new Real(u, p), url = String(u);
        if (/\\/ws\\/coral(\\?|$)/.test(url)) ws.addEventListener('message', e => {
            if (e.__census || !window.__m || typeof e.data !== 'string') return;
            let d; try { d = JSON.parse(e.data); } catch { return; }
            if (d.type !== 'coral_update' && d.type !== 'coral_diff') return;
            e.stopImmediatePropagation(); // added when the socket was made, so before the page's onmessage: the page sees only the copy below
            delete d.changed; delete d.removed; delete d.removed_remote; // a diff then changes no row
            if (d.type === 'coral_update') d.sessions = Object.values(window.__m.agents).map(a => window.__m.entry(a));
            const copy = new MessageEvent('message', { data: JSON.stringify(d) }); copy.__census = true; ws.dispatchEvent(copy);
        });
        if (/\\/ws\\/terminal\\//.test(url)) ws.addEventListener('message', e => {
            if (typeof e.data !== 'string') return;
            try { const d = JSON.parse(e.data); if (d && d.type === 'terminal_size') window.__qaPaneSize = { cols: Number(d.cols), rows: Number(d.rows) }; } catch { /* not a control frame */ }
        });
        return ws;
    }
    W.prototype = Real.prototype; W.CONNECTING = 0; W.OPEN = 1; W.CLOSING = 2; W.CLOSED = 3; W.__census = true;
    window.WebSocket = W;
})()`;

// The Terminal view, settled and with no scrollback (#417). The terminal's size is the same in every run (74 x 41 at 1280 x 800 here, measured), but
// what it holds is not: the server seeds a new terminal socket with the pane's output so far (its replay), written while the pane was still 200 x 50,
// before this window resized it. Replayed into 41 rows, that left 9 lines of scrollback in some runs and none in others (6 of 10 runs and 4 of 10,
// measured), and with scrollback xterm's viewport scrolls, which makes it a Tab stop: terminal view 52 or 53 stops. Opening the view again replays the
// same output, so it does not help. So the view is opened, waited on until the server reports the pane at the terminal's size and the replay has stopped
// growing the buffer, and then this window's terminal clears its own scrollback (ESC [3J, written to xterm here, never sent to the agent's pane; the
// screen itself is left as it is). The census measures the view without scrollback, the same way each run. openTerminal is the scene's own tap (a
// phone's one switch); it is tapped only when the Chat view is showing.
async function terminalAtWindowSize(ev, waitFor, openTerminal) {
    const isTerminal = `(() => { const b = document.getElementById('live-view-btn-terminal'); return !!b && (b.classList.contains('active') || b.getAttribute('aria-pressed') === 'true'); })()`;
    const atSize = `(() => { const t = window.getTerminal && window.getTerminal(), p = window.__qaPaneSize; return !!t && t.rows > 0 && !!p && p.cols === t.cols && p.rows === t.rows; })()`;
    if (!(await ev(isTerminal))) await openTerminal();
    await waitFor(atSize, "the agent's pane at this window's terminal size", 15000);
    // the buffer has stopped growing: the same length for 5 samples 100 ms apart (at most 5 s)
    await ev(`new Promise(r => { let last = -1, same = 0, n = 0; const t = setInterval(() => { const b = window.getTerminal().buffer.active, len = b.length; same = len === last ? same + 1 : 0; last = len; if (same >= 5 || ++n >= 50) { clearInterval(t); r(true); } }, 100); })`); // interval-ok: a bounded sampling of the buffer's length
    await ev(`window.getTerminal().write('\\x1b[3J'); true`);
    await waitFor(`window.getTerminal().buffer.active.baseY === 0`, "the terminal's own scrollback cleared", 5000);
}

module.exports = { WF, RUN, RUN_OK, RUN_LIVE, JOB, UPDATE_STAGED, CLOUD_LINKED, CLOUD_IDLE, CLOUD_WAITING, DATA_WORLD, CENSUS_LIVE, terminalAtWindowSize, httpJson, removeScratchWhenFree };
