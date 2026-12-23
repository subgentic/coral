// End-to-end acceptance test for the Agents sidebar tweaks
// (the team's internal Agent Bar Tweaks spec, D1–D7, badge-only D5):
//   - identity chain display_name -> auto_name -> board_job_title -> Agent on
//     row label, avatar initials, header, terminal label and Sending-to
//     placeholder (summary and first_prompt are goal text only, never names or
//     initials); generic spread-merge of WS diffs (omitted preserves,
//     explicit null/empty/value overwrites)
//   - a row is one line, a dot, the name and at most one chip (#9686: the goal line, the sparkle, the banner, the meta row and the context pill moved off it)
//   - no clickable Compact control at any level (users type /compact in chat)
//   - Mode quick action shows Default/Plan/Accept (or "Mode" when unknown)
//   - Agents nav badge counts rows needing attention without reordering rows
//   - the Transcript tab rename
//
// Drives a running Coral server via headless Chrome + Chrome DevTools Protocol.
//
// Expects:
//   CORAL_TEST_URL  — base URL of a running Coral dev server (default http://127.0.0.1:8462)
//   CDP_PORT   — port of a running headless Chrome with --remote-debugging-port
//                (default 9222)
//
// Exits 0 on success, 1 on any failing scenario, 2 on harness error.

const CDP = require('./helpers/cdp');

const BASE = require('./test_base').BASE;

const CDP_PORT = parseInt(process.env.CDP_PORT || '9222', 10);

const results = [];
function check(label, cond, detail) {
    const verdict = cond ? 'PASS' : 'FAIL';
    const line = `[${verdict}] ${label}${detail ? ' — ' + detail : ''}`;
    results.push({ verdict, label, line });
    console.log(line);
}

const SESSIONS = [
    // 0: named agent with summary, high context -> ctx-error label, no action
    { name: 'coral-go', display_name: 'Lead Dev', agent_type: 'claude', session_id: 'sid-a',
      summary: 'Refactoring the store layer', context_pct: 87, context_window: 200000,
      working: true, working_directory: '/repo/coral-go' },
    // 1: unnamed agent, no summary, first_prompt fallback, waiting for input
    { name: 'coral-go', display_name: '', agent_type: 'claude', session_id: 'sid-b',
      summary: '', first_prompt: 'Please fix the flaky\n  websocket reconnect test in xterm_renderer.js',
      context_pct: 42, waiting_for_input: true, working_directory: '/repo/coral-go' },
    // 2: unnamed agent, nothing at all -> "No goal yet"; not_started; full context
    { name: 'coral-go', display_name: '', agent_type: 'claude', session_id: 'sid-c',
      summary: '', first_prompt: '', context_pct: 100, not_started: true,
      working_directory: '/repo/coral-go' },
    // 3: terminal, nothing -> no goal affordance
    { name: 'coral-go', display_name: '', agent_type: 'terminal', session_id: 'sid-d',
      summary: '', first_prompt: '', context_pct: 0, working_directory: '/repo/coral-go' },
    // 4: unnamed, board job title, path-style first prompt (screenshot case)
    { name: 'coral-go', display_name: '', agent_type: 'claude', session_id: 'sid-g',
      board_job_title: 'Release Wrangler', summary: '',
      first_prompt: '/Users/me/Software/coral/coral-go fix the release workflow', context_pct: 33,
      working_directory: '/repo/coral-go' },
    // 5: named agent in another folder, low context, healthy
    { name: 'other-proj', display_name: 'Zed', agent_type: 'claude', session_id: 'sid-e',
      summary: 'Writing docs', context_pct: 12, working_directory: '/repo/other-proj' },
    // 6: unnamed, summary only (no first_prompt) -> initials fall back to folder
    { name: 'other-proj', display_name: '', agent_type: 'claude', session_id: 'sid-f',
      summary: 'Investigate slow startup on Windows', first_prompt: '', context_pct: 63,
      working_directory: '/repo/other-proj' },
];
const ORDER = SESSIONS.map(s => s.session_id).join(',');

// Installed before any app script runs (Page.addScriptToEvaluateOnNewDocument).
// - GET /api/sessions/live returns the current fixture, so app startup/init
//   loads (and any later refresh) cannot overwrite injected sessions.
// - POST .../send is recorded (and short-circuited) only while
//   window.__sendCalls is an array, so we can prove the context bar sends
//   nothing when clicked.
// - window.WebSocket is wrapped so /ws/coral never opens a real socket
//   (Network.setBlockedURLs does not block WebSocket upgrades). Other sockets
//   (e.g. /ws/terminal) pass through untouched. Attempts are counted in
//   window.__coralWsAttempts so the test can prove the stub intercepted them.
const PRE_NAV_STUB = `
    window.__fixture = ${JSON.stringify(SESSIONS)};
    window.__sendCalls = null;
    window.__coralWsAttempts = 0;
    (function () {
        const RealWS = window.WebSocket;
        function StubCoralWS(url) {
            this.url = String(url);
            this.readyState = 0; // CONNECTING forever: never opens, never closes
            this.onopen = this.onmessage = this.onclose = this.onerror = null;
        }
        StubCoralWS.prototype.send = function () {};
        StubCoralWS.prototype.close = function () {};
        StubCoralWS.prototype.addEventListener = function () {};
        StubCoralWS.prototype.removeEventListener = function () {};
        function WrappedWS(url, protocols) {
            if (/\\/ws\\/coral(\\?|$)/.test(String(url))) { window.__coralWsAttempts++; return new StubCoralWS(url); }
            return protocols === undefined ? new RealWS(url) : new RealWS(url, protocols);
        }
        WrappedWS.prototype = RealWS.prototype;
        WrappedWS.CONNECTING = 0; WrappedWS.OPEN = 1; WrappedWS.CLOSING = 2; WrappedWS.CLOSED = 3;
        window.__RealWebSocket = RealWS;
        window.WebSocket = WrappedWS;
    })();
    window.__origFetch = window.fetch.bind(window);
    window.fetch = (url, opts) => {
        const u = String(url);
        const path = u.replace(/^https?:\\/\\/[^/]+/, '').split('?')[0];
        const method = ((opts && opts.method) || 'GET').toUpperCase();
        const json = (body) => Promise.resolve(new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } }));
        if (path === '/api/sessions/live' && method === 'GET') return json(window.__fixture);
        if (Array.isArray(window.__sendCalls) && /\\/send$/.test(path)) { window.__sendCalls.push({ url: u, body: opts && opts.body }); return json({}); }
        return window.__origFetch(url, opts);
    };
`;

async function run() {
    const client = await CDP({ port: CDP_PORT });
    const { Page, Runtime, Emulation, Network } = client;
    await Promise.all([Page.enable(), Runtime.enable(), Network.enable()]);
    await Page.addScriptToEvaluateOnNewDocument({ source: require('./helpers/phone_agents_mode').SOURCE });
    // Belt and braces against fixture overwrite: stub the HTTP list endpoint
    // (startup + refresh loads) AND stub the live-update socket constructor.
    await Page.addScriptToEvaluateOnNewDocument({ source: PRE_NAV_STUB });
    // Independent proof from the network layer: count real WebSocket upgrades.
    const wsCreated = [];
    Network.webSocketCreated(({ url }) => wsCreated.push(url));
    await Emulation.setDeviceMetricsOverride({ width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });

    async function evalInPage(expr) {
        const r = await Runtime.evaluate({ expression: expr, awaitPromise: true, returnByValue: true });
        if (r.exceptionDetails) throw new Error('page eval: ' + JSON.stringify(r.exceptionDetails));
        return r.result.value;
    }
    const sleep = (ms) => new Promise(r => setTimeout(r, ms));
    // Condition waits (#3118). Soft: on timeout they return and the next check() reports what is wrong.
    const { waitFor, waitStable, nextFrame } = require('./helpers/wait').bind(evalInPage);
    const until = (expression, what, timeout = 5000) => waitFor(expression, what, { soft: true, timeout });
    const selected = sid => until(`document.querySelector('#live-sessions-list .session-group-item.active')?.dataset.sessionId === ${JSON.stringify(sid)} && /^Message /.test(document.getElementById('command-input').placeholder)`, `${sid} selected`);
    // Keep the HTTP stub and the rendered list in lockstep.
    const setFixture = (sessions) => evalInPage(`window.__fixture = ${JSON.stringify(sessions)}; window._coralSetLiveSessions(window.__fixture); true`);

    const guard = await require('./helpers/settings_guard').guardSettings(); // the settings this suite changes are put back in its finally (#4849)
    try {
        await Page.addScriptToEvaluateOnNewDocument({ source: require('./helpers/team_grouping').SOURCE }); // the Team view: the list is grouped by status unless chosen (#21466)
        await Page.navigate({ url: BASE + '/' });
        await Page.loadEventFired();
        // Wait for the app module to expose its globals.
        await until(`typeof window._coralSetLiveSessions === 'function'`, 'the app hooks', 10000);
        // Another suite in this Chrome can leave the sleeping group expanded (agent_state, agent_list_compact); this
        // suite expects the default, so start from clean storage and reload (#3118).
        await evalInPage(`localStorage.clear(); true`); await Page.reload(); await Page.loadEventFired();
        await until(`typeof window._coralSetLiveSessions === 'function'`, 'the app hooks after the reload', 10000);
        check('app exposes _coralSetLiveSessions hook',
            await evalInPage(`typeof window._coralSetLiveSessions === 'function'`));

        // Switch to Agents tab / desktop layout and render our fixture.
        check('fetch stub is installed before app start', await evalInPage(`typeof window.__origFetch === 'function' && Array.isArray(window.__fixture)`));
        await evalInPage(`localStorage.setItem('coral-group-by-team', 'false'); window.switchNavTab('agents'); true`);
        await setFixture(SESSIONS);
        // A startup-style reload through the real API path must keep the fixture.
        await evalInPage(`window._coralLoadLiveSessions()`);
        await waitStable(`document.querySelectorAll('#live-sessions-list .session-group-item').length`, 'the reloaded list', 300).catch(() => {});
        check('startup /api/sessions/live load cannot overwrite fixture',
            await evalInPage(`document.querySelectorAll('#live-sessions-list .session-group-item').length`) === SESSIONS.length);

        // WebSocket isolation: the app tried to open /ws/coral, the stub caught
        // it, and the browser opened zero real coral sockets.
        const wsAttempts = await evalInPage(`window.__coralWsAttempts`);
        check('app attempted /ws/coral and hit the stub', wsAttempts >= 1, `attempts=${wsAttempts}`);
        check('zero real /ws/coral sockets created', !wsCreated.some(u => /\/ws\/coral/.test(u)), JSON.stringify(wsCreated));
        check('WebSocket constants preserved for app code', await evalInPage(`WebSocket.OPEN === 1 && WebSocket.CLOSED === 3`));
        // Fixture stability: nothing can tick in from the server over time.
        const before = await evalInPage(`Array.from(document.querySelectorAll('#live-sessions-list .session-group-item')).map(li => li.dataset.sessionId).join(',')`);
        await sleep(1500); // sleep-ok: the fixture must hold over time with no live socket
        const after = await evalInPage(`Array.from(document.querySelectorAll('#live-sessions-list .session-group-item')).map(li => li.dataset.sessionId).join(',')`);
        check('fixture stable over time with no live socket', before === after && after === ORDER, after);
        check('still zero real /ws/coral sockets after settling', !wsCreated.some(u => /\/ws\/coral/.test(u)), JSON.stringify(wsCreated));

        const rows = await evalInPage(`
            Array.from(document.querySelectorAll('#live-sessions-list .session-group-item')).map(li => {
                const q = (sel) => li.querySelector(sel);
                const cs = (el) => el ? getComputedStyle(el).display : null;
                const goal = q('.session-goal');
                return {
                    sid: li.dataset.sessionId,
                    label: q('.session-label') ? q('.session-label').textContent.trim() : null,
                    labelTitle: q('.session-label') ? q('.session-label').getAttribute('title') : null,
                    emptyLabelOnclick: q('.session-goal-empty-label') ? q('.session-goal-empty-label').getAttribute('onclick') : null,
                    emptyLabelTitle: q('.session-goal-empty-label') ? q('.session-goal-empty-label').getAttribute('title') : null,
                    emptyLabelCursor: q('.session-goal-empty-label') ? getComputedStyle(q('.session-goal-empty-label')).cursor : null,
                    rowCursor: getComputedStyle(li).cursor,
                    sparkleW: q('.sidebar-goal-btn-inline') ? q('.sidebar-goal-btn-inline').getBoundingClientRect().width : null,
                    sparkleH: q('.sidebar-goal-btn-inline') ? q('.sidebar-goal-btn-inline').getBoundingClientRect().height : null,
                    sparkleAria: q('.sidebar-goal-btn-inline') ? q('.sidebar-goal-btn-inline').getAttribute('aria-label') : null,
                    goalText: goal ? goal.textContent.replace(/\\s+/g, ' ').trim() : null,
                    goalEmpty: !!q('.session-goal-empty'),
                    goalBtnVisible: q('.sidebar-goal-btn') ? parseFloat(getComputedStyle(q('.sidebar-goal-btn')).opacity) > 0 : false,
                    hasGoal: !!goal,
                    initials: q('.agent-avatar-initials') ? q('.agent-avatar-initials').textContent.trim() : null,
                    avatarW: q('.agent-avatar') ? q('.agent-avatar').getBoundingClientRect().width : null,
                    avatarRgb: q('.agent-avatar') ? (getComputedStyle(q('.agent-avatar')).backgroundColor.match(/\\d+/g) || []).slice(0, 3).join(',') : null,
                    avatarEmoji: q('.agent-avatar-emoji') ? q('.agent-avatar-emoji').textContent.trim() : null,
                    initialsFont: q('.agent-avatar-initials') ? getComputedStyle(q('.agent-avatar-initials')).fontSize : null,
                    ctxLabel: q('.context-bar-label') ? q('.context-bar-label').textContent.trim() : null,
                    compactBtn: !!q('.context-compact-btn'),
                    ctxClickables: q('.session-context-bar') ? q('.session-context-bar').querySelectorAll('button, a, [onclick], [role="button"]').length : 0,
                    ctxHasOnclick: q('.session-context-bar') ? q('.session-context-bar').hasAttribute('onclick') : false,
                    bannerDisplay: cs(q('.session-mobile-banner-row')),
                    metaDisplay: cs(q('.session-mobile-meta')),
                    bannerText: q('.session-mobile-banner') ? q('.session-mobile-banner').textContent.trim() : null,
                    padTop: getComputedStyle(li).paddingTop,
                    height: ((m => { if (!m) return li.getBoundingClientRect().height; m.style.display = 'none'; const hh = li.getBoundingClientRect().height; m.style.display = ''; return hh; })(li.querySelector('.session-meta-line'))), modelH: (li.querySelector('.session-model') ? li.querySelector('.session-model').getBoundingClientRect().height : 0),
                    attention: li.classList.contains('needs-attention'),
                    ariaLabel: li.getAttribute('aria-label'),
                    ctxPill: q('.session-ctx-pill') ? q('.session-ctx-pill').textContent.trim() : null,
                    attnPill: q('.session-attention-pill') ? q('.session-attention-pill').textContent.trim() : null, needMark: !!q('.mk-need'),
                };
            })
        `);

        check('renders all fixture rows', rows.length === SESSIONS.length, `got ${rows.length}`);
        const bySid = Object.fromEntries(rows.map(r => [r.sid, r]));

        // D5 badge-only: ordering preserved exactly (folders are grouped by
        // insertion order; within a folder the payload order is kept).
        const order = rows.map(r => r.sid).join(',');
        check('every row is one line, 33 px (#9686, agent sidebar v2) less its model line (Show model is on by default, #14977, and an agent with no model on record shows its provider there, task #22337; mock v2 draws no model line)', rows.every(r => r.height - r.modelH >= 32 && r.height - r.modelH <= 34), JSON.stringify(rows.map(r => [r.height, r.modelH])));
        check('session ordering preserved (no attention sort)',
            order === ORDER, order);

        // D1 identity
        // Screenshot cases (task #85): a sentence or a path in first_prompt is
        // goal text, never a name or initials.
        check('sentence prompt is not the row label (Agent)', bySid['sid-b'].label === 'coral-go · Claude', bySid['sid-b'].label);
        check('row label has no native title (the row\'s own hover tip names the agent first, and a native one covered the next row, #9822)', bySid['sid-b'].labelTitle === null && bySid['sid-g'].labelTitle === null, `${bySid['sid-b'].labelTitle} / ${bySid['sid-g'].labelTitle}`);
        check('path prompt with board_job_title uses the job title as label', bySid['sid-g'].label === 'Release Wrangler', bySid['sid-g'].label);
        check('identity from board_job_title, not path words (aria-label)', /^Release Wrangler, /.test(bySid['sid-g'].ariaLabel || ''), bySid['sid-g'].ariaLabel);
        check('row label with no identity falls back to Agent', bySid['sid-c'].label === 'coral-go · Claude', bySid['sid-c'].label);
        check('summary is goal text only, never the row label', bySid['sid-f'].label === 'other-proj · Claude', bySid['sid-f'].label);
        check('terminal row label falls back to Terminal', bySid['sid-d'].label === 'Terminal', bySid['sid-d'].label);
        // Passive "No goal yet" label: no click handler, no action title, no pointer.
        check('identity never derives from prompt words (aria-label Agent)', /^coral-go, Claude, /.test(bySid['sid-b'].ariaLabel || ''), bySid['sid-b'].ariaLabel);
        // AGENT_LIST_COMPACT supersedes D1 avatars in the list: no avatar element in any row.
        check('no avatar element in list rows (AGENT_LIST_COMPACT)', rows.every(r => r.avatarW === null && r.initials === null && r.avatarEmoji === null), JSON.stringify(rows.map(r => [r.avatarW, r.initials])));
        check('identity never derives from mutable summary (aria-label Agent)', /^other-proj, Claude, /.test(bySid['sid-f'].ariaLabel || ''), bySid['sid-f'].ariaLabel);
        check('identity from display_name when present (aria-label)', /^Zed, /.test(bySid['sid-e'].ariaLabel || ''), bySid['sid-e'].ariaLabel);
        check('named agent aria-label carries identity + state (+ context suffix at >= 80%)', /^Lead Dev, (Working|Idle)(, context (87%|full))?$/.test(bySid['sid-a'].ariaLabel || ''), bySid['sid-a'].ariaLabel);

        // D2 desktop hides mobile-only rows

        // D3 context bar
        check('needs-input row draws the amber needs-you mark and no pill (agent sidebar v2, task #22105)', bySid['sid-b'].needMark === true && bySid['sid-b'].attnPill === null, JSON.stringify([bySid['sid-b'].needMark, bySid['sid-b'].attnPill]));
        // Operator decision (task #75): the context bar is informational only.
        check('no Compact control at >= 80%', !bySid['sid-a'].compactBtn && bySid['sid-a'].ctxClickables === 0 && !bySid['sid-a'].ctxHasOnclick);
        check('no Compact control at 100%', !bySid['sid-c'].compactBtn && bySid['sid-c'].ctxClickables === 0 && !bySid['sid-c'].ctxHasOnclick);
        check('no Compact control below 80%', !bySid['sid-b'].compactBtn && bySid['sid-b'].ctxClickables === 0);
        check('no Compact control anywhere in the agent list',
            await evalInPage(`document.querySelectorAll('#live-sessions-list .context-compact-btn, #live-sessions-list .session-context-bar button').length`) === 0);
        check('compactSession plumbing removed', await evalInPage(`typeof window.compactSession`) === 'undefined');

        // D6 density

        // D5: the Agents nav attention badge was removed; rows still carry needs-attention
        check('no Agents nav badge', await evalInPage(`document.getElementById('nav-tab-agents-badge')`) == null);
        const attn = rows.filter(r => r.attention).map(r => r.sid).join(',');
        check('needs-attention rows are sid-b and sid-c', attn === 'sid-b,sid-c', attn);

        // D1 header + placeholder + D4 mode label via selectLiveSession on the
        // unnamed first_prompt row.
        await evalInPage(`window.selectLiveSession('coral-go', 'claude', 'sid-b'); true`);
        await selected('sid-b');
        // D7 naming: the Chat view's switch is the status line's, which an open agent draws (the header's own Chat button is gone, task #26753)
        await until(`!!document.querySelector('#chat-status-bar .chat-status-terminal')`, 'the status line mounts (it is lazy, task #26831)', 8000);
        const tab = await evalInPage(`(() => ({ sideTab: !!document.getElementById('agentic-tab-history'), chatBtn: !!document.querySelector('#chat-status-bar .chat-status-terminal') }))()`);
        check('transcript lives in the center Chat view, not a side tab', tab && !tab.sideTab && tab.chatBtn, JSON.stringify(tab));
        const header = await evalInPage(`(() => ({
            name: document.getElementById('session-name').textContent,
            term: (document.getElementById('terminal-header-label') || {}).textContent || '',
            placeholder: document.getElementById('command-input').placeholder,
            modeLabel: (document.querySelector('#btn-mode-toggle .btn-label') || {}).textContent || null,
            modeTip: (document.getElementById('btn-mode-toggle') || { getAttribute(){ return null; } }).getAttribute('data-tooltip'),
        }))()`);
        check('header is Agent for a prompt-only session (prompt is not identity)', header.name === 'coral-go', header.name);
        check('terminal header label is the identity only (no session id suffix)', header.term === 'coral-go', header.term);
        check('placeholder "Message" uses resolved identity',
            /^Message coral-go,/.test(header.placeholder), header.placeholder);
        // The fixture session has no real terminal, so the poll returns an
        // error placeholder rather than a buffer -> label must fall back.
        check('Mode label falls back to "Mode" when undetectable', header.modeLabel === 'Mode', header.modeLabel);
        check('Mode aria-label explains unknown state', /^Mode: unknown\. Click to cycle Claude's permission mode/.test(await evalInPage(`document.getElementById('btn-mode-toggle').getAttribute('aria-label')`)));

        // D4: feed a fake terminal buffer and trigger the rescan hook.
        await evalInPage(`const pc = document.getElementById('pane-capture'); pc.dataset.captureState = 'ok'; pc.textContent = '⏸ plan mode on (shift+tab to cycle)'; document.dispatchEvent(new CustomEvent('coral:terminal-updated')); true`);
        const plan = await evalInPage(`(() => ({ label: document.querySelector('#btn-mode-toggle .btn-label').textContent, tip: document.getElementById('btn-mode-toggle').getAttribute('data-tooltip') }))()`);
        check('Mode label tracks buffer: Plan', plan.label === 'Plan', plan.label);
        check('Mode tooltip: Plan is followed by a mode that depends on the session (Bypass, Auto or Default), so it is not named ahead', plan.tip === 'Current: Plan. Click for the next mode (Shift+Tab).', plan.tip);
        check('Mode aria-label names current and next mode', await evalInPage(`document.getElementById('btn-mode-toggle').getAttribute('aria-label')`) === 'Mode: Plan. Click for the next mode (Shift+Tab).');
        await evalInPage(`document.getElementById('pane-capture').textContent = '⏵⏵ accept edits on (shift+tab to cycle)'; document.dispatchEvent(new CustomEvent('coral:terminal-updated')); true`);
        check('Mode label tracks buffer: Accept', await evalInPage(`document.querySelector('#btn-mode-toggle .btn-label').textContent`) === 'Accept');
        // Claude's own names for every state (Claude 2.1.308's mode table): an agent started in Auto is told Auto, not Accept Edits
        for (const [footer, label, tip] of [['⏵⏵ auto mode on (shift+tab to cycle)', 'Auto', 'Current: Auto. Click to switch to Manual (Shift+Tab).'], ['⏵⏵ bypass permissions on (shift+tab to cycle)', 'Bypass', 'Current: Bypass Permissions. Click for the next mode (Shift+Tab).'], ['⏵⏵ accept edits on (shift+tab to cycle)', 'Accept', 'Current: Accept Edits. Click to switch to Plan (Shift+Tab).']]) {
            await evalInPage(`document.getElementById('pane-capture').textContent = ${JSON.stringify(footer)}; document.dispatchEvent(new CustomEvent('coral:terminal-updated')); true`);
            const got = await evalInPage(`(() => ({ label: document.querySelector('#btn-mode-toggle .btn-label').textContent, tip: document.getElementById('btn-mode-toggle').getAttribute('data-tooltip') }))()`);
            check(`Mode button names the footer "${footer.slice(3, 20)}" as ${label}`, got.label === label && got.tip === tip, JSON.stringify(got));
        }
        // the hook's mode (live_permission_mode) answers for the LABEL when there is no mode line to read, and says it was reported by the agent; a readable mode line is newer (Shift+Tab at an idle prompt
        // sends no hook event) and wins; an unknown value is ignored. Key presses are never counted from it (mode_cycle.test.js; Security, #5979).
        await evalInPage(`document.getElementById('pane-capture').textContent = '> no mode line here'; (async () => { (await import((window.__coralStatic||'/static/')+'state.js')).state.currentSession.live_permission_mode = 'auto'; document.dispatchEvent(new CustomEvent('coral:terminal-updated')); return true; })()`);
        check('Mode button: with no mode line on the screen the hook signal (live_permission_mode) answers', await evalInPage(`document.querySelector('#btn-mode-toggle .btn-label').textContent`) === 'Auto');
        check('Mode button: a mode the agent reported is a label only: the tooltip says so and names no next step (Security, #5979)', await evalInPage(`document.getElementById('btn-mode-toggle').getAttribute('data-tooltip')`) === 'Current: Auto (reported by the agent). Click for the next mode (Shift+Tab).');
        await evalInPage(`document.getElementById('pane-capture').textContent = '⏵⏵ accept edits on (shift+tab to cycle)'; document.dispatchEvent(new CustomEvent('coral:terminal-updated')); true`);
        check('Mode button: a readable mode line wins over an older hook signal, and the tooltip names the next step from the screen', await evalInPage(`document.querySelector('#btn-mode-toggle .btn-label').textContent`) === 'Accept' && await evalInPage(`document.getElementById('btn-mode-toggle').getAttribute('data-tooltip')`) === 'Current: Accept Edits. Click to switch to Plan (Shift+Tab).');
        await evalInPage(`document.getElementById('pane-capture').textContent = '> no mode line here'; (async () => { (await import((window.__coralStatic||'/static/')+'state.js')).state.currentSession.live_permission_mode = 'bogus'; document.dispatchEvent(new CustomEvent('coral:terminal-updated')); return true; })()`);
        check('Mode button: an unknown signal value is ignored: unknown', await evalInPage(`document.querySelector('#btn-mode-toggle .btn-label').textContent`) === 'Mode');
        await evalInPage(`(async () => { delete (await import((window.__coralStatic||'/static/')+'state.js')).state.currentSession.live_permission_mode; return true; })()`);
        // only the footer counts: a conversation that mentions another mode higher up does not change the state
        await evalInPage(`document.getElementById('pane-capture').textContent = 'we should try plan mode and auto mode later\\n' + '\\n'.repeat(1) + 'more\\n'.repeat(10) + '❯ \\n  ⏵⏵ auto mode on (shift+tab to cycle)'; document.dispatchEvent(new CustomEvent('coral:terminal-updated')); true`);
        check('Mode button reads the footer, not words higher up', await evalInPage(`document.querySelector('#btn-mode-toggle .btn-label').textContent`) === 'Auto');
        await evalInPage(`document.getElementById('pane-capture').textContent = '> some prompt'; document.dispatchEvent(new CustomEvent('coral:terminal-updated')); true`);
        const def = await evalInPage(`(() => ({ label: document.querySelector('#btn-mode-toggle .btn-label').textContent, tip: document.getElementById('btn-mode-toggle').getAttribute('data-tooltip') }))()`);
        check('Mode label: a screen with no mode line is unknown (Mode), never guessed as Default', def.label === 'Mode', def.label);
        await evalInPage(`document.getElementById('pane-capture').textContent = '❯ \\n  ⏸ manual mode on (shift+tab to cycle)'; document.dispatchEvent(new CustomEvent('coral:terminal-updated')); true`);
        const man = await evalInPage(`(() => ({ label: document.querySelector('#btn-mode-toggle .btn-label').textContent, tip: document.getElementById('btn-mode-toggle').getAttribute('data-tooltip') }))()`);
        check('Mode label tracks buffer: Manual (Claude 2.1.307: "manual mode on")', man.label === 'Manual' && man.tip === 'Current: Manual (Default in Settings). Click to switch to Accept Edits (Shift+Tab).' && await evalInPage(`document.getElementById('btn-mode-toggle').getAttribute('aria-label')`) === 'Mode: Manual (Default in Settings). Click to switch to Accept Edits (Shift+Tab).', JSON.stringify(man));
        

        // Regression: a live coral_diff tick that omits first_prompt (and has no
        // display_name/summary) must not blank the row goal, initials, header
        // or placeholder of the selected unnamed session.
        check('WS handler hook exposed', await evalInPage(`typeof window._coralHandleWsMessage === 'function'`));

        // Regression: when an active session becomes sleeping, explicit null
        // context fields from the server must clear values retained by the
        // generic spread-merge and remove the stale bar without a page reload.
        await evalInPage(`window._coralHandleWsMessage({ type: 'coral_diff', changed: [
            { name: 'coral-go', agent_type: 'claude', session_id: 'sid-c',
              status: 'Sleeping', sleeping: true, not_started: false,
              context_pct: null, context_window: null }
        ], removed: [] }); true`);
        await nextFrame();
        const clearedContext = await evalInPage(`(() => {
            const li = document.querySelector('#live-sessions-list [data-session-id="sid-c"]');
            const session = window._coralGetLiveSessions().find(s => s.session_id === 'sid-c');
            return {
                hasBar: !!(li && li.querySelector('.session-context-bar')),
                sleeping: session ? session.sleeping : undefined,
                pct: session ? session.context_pct : undefined,
                window: session ? session.context_window : undefined,
            };
        })()`);
        check('active ctx-full session becomes sleeping with explicit null context',
            clearedContext.sleeping === true && clearedContext.pct === null && clearedContext.window === null,
            JSON.stringify(clearedContext));
        check('sleep transition removes stale ctx full bar without reload',
            !clearedContext.hasBar, JSON.stringify(clearedContext));

        await evalInPage(`window._coralHandleWsMessage({ type: 'coral_diff', changed: [
            { name: 'coral-go', display_name: '', agent_type: 'claude', session_id: 'sid-b', summary: '',
              context_pct: 45, waiting_for_input: true, working: false, working_directory: '/repo/coral-go' }
        ], removed: [] }); true`);
        await nextFrame();
        const afterDiff = await evalInPage(`(() => {
            const li = document.querySelector('#live-sessions-list [data-session-id="sid-b"]');
            return {
                aria: li ? li.getAttribute('aria-label') : null,
                ctx: (window._coralGetLiveSessions().find(s => s.session_id === 'sid-b') || {}).context_pct,
                header: document.getElementById('session-name').textContent,
                term: (document.getElementById('terminal-header-label') || {}).textContent || '',
                placeholder: document.getElementById('command-input').placeholder,
                order: Array.from(document.querySelectorAll('#live-sessions-list .session-group-item')).map(li => li.dataset.sessionId).join(','),
            };
        })()`);
        check('diff without first_prompt keeps Agent identity (aria-label)', /^coral-go, Claude, /.test(afterDiff.aria || ''), afterDiff.aria);
        check('diff still applies changed fields (context_pct 45 in state)', afterDiff.ctx === 45, String(afterDiff.ctx));
        check('diff without first_prompt keeps header identity', afterDiff.header === 'coral-go', afterDiff.header);
        check('diff without first_prompt keeps terminal label identity', afterDiff.term === 'coral-go', afterDiff.term);
        check('diff without first_prompt keeps its placeholder', /^Message coral-go/.test(afterDiff.placeholder), afterDiff.placeholder);
        // sid-c went to sleep above. A sleeping agent is a row after the awake ones of its group (up to three asleep stay rows, #10062), so sid-c moves to the end of its group
        // (after sid-g); every other row keeps its place.
        const ORDER_ASLEEP = 'sid-a,sid-b,sid-d,sid-g,sid-c,sid-e,sid-f';
        check('diff does not reorder sessions', afterDiff.order === ORDER_ASLEEP, afterDiff.order);

        // display_name / summary updates in a diff must still win.
        await evalInPage(`window._coralHandleWsMessage({ type: 'coral_diff', changed: [
            { name: 'coral-go', display_name: 'Renamed Bot', agent_type: 'claude', session_id: 'sid-b', summary: 'Now writing tests',
              context_pct: 45, waiting_for_input: true, working_directory: '/repo/coral-go' }
        ] }); true`);
        await nextFrame();
        const afterRename = await evalInPage(`(() => {
            const li = document.querySelector('#live-sessions-list [data-session-id="sid-b"]');
            return { label: li.querySelector('.session-label').textContent.trim(),
                     aria: li.getAttribute('aria-label'), header: document.getElementById('session-name').textContent,
                     placeholder: document.getElementById('command-input').placeholder };
        })()`);
        check('diff display_name update applies to row + header', afterRename.label === 'Renamed Bot' && afterRename.header === 'Renamed Bot', JSON.stringify(afterRename));
        check('aria-label follows display_name after rename', /^Renamed Bot, /.test(afterRename.aria || ''), afterRename.aria);
        check('placeholder follows display_name after rename', /^Message Renamed Bot/.test(afterRename.placeholder), afterRename.placeholder);
        await setFixture(SESSIONS);


        // ── auto_name precedence + generic merge semantics ────────────────
        check('live-sessions read hook exposed', await evalInPage(`typeof window._coralGetLiveSessions === 'function'`));
        const snapshotF = await evalInPage(`JSON.stringify(window._coralGetLiveSessions().find(s => s.session_id === 'sid-f'))`);
        // A minimal diff carrying only auto_name: every omitted field must survive.
        await evalInPage(`window._coralHandleWsMessage({ type: 'coral_diff', changed: [
            { name: 'other-proj', agent_type: 'claude', session_id: 'sid-f', auto_name: 'Store Refactorer' }
        ] }); true`);
        await nextFrame();
        const rowF = () => evalInPage(`(() => {
            const li = document.querySelector('#live-sessions-list [data-session-id="sid-f"]');
            return { label: li.querySelector('.session-label').textContent.trim(), aria: li.getAttribute('aria-label'),
                     ctx: (window._coralGetLiveSessions().find(s => s.session_id === 'sid-f') || {}).context_pct,
                     order: Array.from(document.querySelectorAll('#live-sessions-list .session-group-item')).map(li => li.dataset.sessionId).join(',') };
        })()`);
        let f = await rowF();
        check('auto_name becomes the row label when no display_name', f.label === 'Store Refactorer', f.label);
        check('auto_name drives the aria-label identity', /^Store Refactorer, /.test(f.aria || ''), f.aria);
        check('auto_name diff keeps omitted context_pct', f.ctx === 63, String(f.ctx));
        check('auto_name diff does not reorder', f.order === ORDER, f.order);
        const mergedF = JSON.parse(await evalInPage(`JSON.stringify(window._coralGetLiveSessions().find(s => s.session_id === 'sid-f'))`));
        const prevF = JSON.parse(snapshotF);
        const lostKeys = Object.keys(prevF).filter(k => JSON.stringify(mergedF[k]) !== JSON.stringify(prevF[k]));
        check('generic merge preserves every omitted field', lostKeys.length === 0 && mergedF.auto_name === 'Store Refactorer', `changed=${JSON.stringify(lostKeys)}`);
        check('merge does not alias the previous object', await evalInPage(`window.__fixture.find(s => s.session_id === 'sid-f').auto_name === undefined`));

        // Header / terminal label / placeholder follow auto_name.
        await evalInPage(`window.selectLiveSession('other-proj', 'claude', 'sid-f'); true`);
        await selected('sid-f');
        const hdrF = await evalInPage(`({ name: document.getElementById('session-name').textContent, term: (document.getElementById('terminal-header-label') || {}).textContent || '', ph: document.getElementById('command-input').placeholder })`);
        check('header uses auto_name', hdrF.name === 'Store Refactorer', hdrF.name);
        check('terminal label uses auto_name', hdrF.term === 'Store Refactorer', hdrF.term);
        check('placeholder uses auto_name', /^Message Store Refactorer,/.test(hdrF.ph), hdrF.ph);

        // Summary-only update: goal changes, identity does not.
        await evalInPage(`window._coralHandleWsMessage({ type: 'coral_diff', changed: [
            { name: 'other-proj', agent_type: 'claude', session_id: 'sid-f', summary: 'Now profiling startup' }
        ] }); true`);
        await nextFrame();
        f = await rowF();
        const hdrF2 = await evalInPage(`({ name: document.getElementById('session-name').textContent, ph: document.getElementById('command-input').placeholder })`);
        check('summary-only diff leaves label + aria identity unchanged', f.label === 'Store Refactorer' && /^Store Refactorer, /.test(f.aria || ''), JSON.stringify(f));
        check('summary-only diff leaves header + placeholder unchanged', hdrF2.name === 'Store Refactorer' && /^Message Store Refactorer/.test(hdrF2.ph), JSON.stringify(hdrF2));

        // Explicit values overwrite: null clears auto_name, "" clears summary, a number replaces context_pct.
        await evalInPage(`window._coralHandleWsMessage({ type: 'coral_diff', changed: [
            { name: 'other-proj', agent_type: 'claude', session_id: 'sid-f', auto_name: null, summary: '', context_pct: 71 }
        ] }); true`);
        await nextFrame();
        f = await rowF();
        const hdrF3 = await evalInPage(`({ name: document.getElementById('session-name').textContent, ph: document.getElementById('command-input').placeholder })`);
        check('explicit null auto_name falls back to Agent', f.label === 'other-proj · Claude' && hdrF3.name === 'other-proj' && /^Message other-proj/.test(hdrF3.ph), JSON.stringify({ f, hdrF3 }));
        check('aria identity falls back to Agent after auto_name cleared', /^other-proj, Claude, /.test(f.aria || ''), f.aria);
        check('explicit context_pct value overwrites', f.ctx === 71, String(f.ctx));

        // display_name always beats auto_name.
        await evalInPage(`window._coralHandleWsMessage({ type: 'coral_diff', changed: [
            { name: 'other-proj', agent_type: 'claude', session_id: 'sid-e', auto_name: 'Somebody Else' }
        ] }); true`);
        await nextFrame();
        const rowE = await evalInPage(`(() => { const li = document.querySelector('#live-sessions-list [data-session-id="sid-e"]'); return { label: li.querySelector('.session-label').textContent.trim(), aria: li.getAttribute('aria-label') }; })()`);
        check('display_name beats auto_name', rowE.label === 'Zed' && /^Zed, /.test(rowE.aria || ''), JSON.stringify(rowE));

        // New session arriving via diff is taken intact (no merge partner).
        await evalInPage(`window.__newSessionPayload = { name: 'coral-go', agent_type: 'claude', session_id: 'sid-new', display_name: '', summary: '', first_prompt: '/repo/coral-go/.github/workflows/release.yml audit this', context_pct: 5, working_directory: '/repo/coral-go' };
            window._coralHandleWsMessage({ type: 'coral_diff', changed: [window.__newSessionPayload] }); true`);
        await nextFrame();
        await evalInPage(`document.querySelectorAll('#live-sessions-list .folder-more-row .row-btn[aria-expanded="false"]').forEach(b => b.click()); true`); // a folder shows its first 5 (#10319): the sixth agent of /repo/coral-go is behind Show 1 more
        await nextFrame();
        const rowNew = await evalInPage(`(() => { const li = document.querySelector('#live-sessions-list [data-session-id="sid-new"]'); return li ? { label: li.querySelector('.session-label').textContent.trim(), aria: li.getAttribute('aria-label'), count: window._coralGetLiveSessions().length } : null; })()`);
        check('new session via diff renders intact (path prompt -> Agent identity)', rowNew && rowNew.label === 'coral-go · Claude' && /^coral-go, Claude, /.test(rowNew.aria || '') && rowNew.count === SESSIONS.length + 1, JSON.stringify(rowNew));
        check('new session merge does not alias incoming payload', await evalInPage(`window._coralGetLiveSessions().find(s => s.session_id === 'sid-new') !== window.__newSessionPayload`));

        // A full update follows the same contract: omitted fields survive,
        // explicit empty/null/value fields overwrite, and the incoming object
        // is not retained by reference.
        await evalInPage(`window.__fullSessionPayload = { name: 'coral-go', agent_type: 'claude', session_id: 'sid-new', summary: null, context_pct: 0 };
            window._coralHandleWsMessage({ type: 'coral_update', sessions: [window.__fullSessionPayload] }); true`);
        const fullMerged = await evalInPage(`(() => { const s = window._coralGetLiveSessions()[0]; return { count: window._coralGetLiveSessions().length, first: s.first_prompt, summary: s.summary, pct: s.context_pct, distinct: s !== window.__fullSessionPayload }; })()`);
        check('full update preserves omitted fields', fullMerged.count === 1 && fullMerged.first === '/repo/coral-go/.github/workflows/release.yml audit this', JSON.stringify(fullMerged));
        check('full update applies explicit null and zero', fullMerged.summary === null && fullMerged.pct === 0, JSON.stringify(fullMerged));
        check('full update merge does not alias incoming payload', fullMerged.distinct);
        await setFixture(SESSIONS);

        // board_job_title identity agrees across header / terminal label / placeholder.
        await evalInPage(`window.selectLiveSession('coral-go', 'claude', 'sid-g'); true`);
        await selected('sid-g');
        const hdrG = await evalInPage(`({ name: document.getElementById('session-name').textContent, term: (document.getElementById('terminal-header-label') || {}).textContent || '', ph: document.getElementById('command-input').placeholder })`);
        check('header uses board_job_title, not the path prompt', hdrG.name === 'Release Wrangler', hdrG.name);
        check('terminal label uses board_job_title', hdrG.term === 'Release Wrangler', hdrG.term);
        // Task #156: no session id anywhere in the selected-agent header except the
        // Open agent tab navigation href. The header carries no branch chip or
        // agent-type badge (removed to declutter it); the branch stays in the
        // session details and the row tooltip.
        await evalInPage(`window._coralHandleWsMessage({ type: 'coral_diff', changed: [ { name: 'coral-go', agent_type: 'claude', session_id: 'sid-g', repo_name: 'cdknorow/coral', branch: 'feature/agent-list-compact' } ] }); true`);
        await nextFrame();
        const hdrLeak = await evalInPage(`(() => {
            const hdr = document.querySelector('#live-session-view .terminal-header');
            const leaks = [];
            if ((hdr.textContent || '').includes('sid-g')) leaks.push('text');
            for (const el of [hdr, ...hdr.querySelectorAll('*')]) {
                for (const a of el.attributes) {
                    if (!a.value.includes('sid-g')) continue;
                    if (el.id === 'terminal-open-window-link' && a.name === 'href') continue;
                    leaks.push(el.tagName + '[' + a.name + ']');
                }
            }
            return { leaks, branchInHeader: (hdr.textContent || '').includes('feature/agent-list-compact'),
                     chip: !!document.getElementById('terminal-branch-chip'), badge: !!document.getElementById('terminal-type-badge') };
        })()`);
        check('selected-agent header leaks no session id (text, title, aria or other attributes)', hdrLeak.leaks.length === 0, JSON.stringify(hdrLeak.leaks));
        // The branch (with its git state) is shown as plain header text by design; what the header must not carry is a branch
        // chip control or an agent-type badge.
        check('the header shows the branch as text, with no branch chip or agent-type badge', !hdrLeak.chip && !hdrLeak.badge && hdrLeak.branchInHeader, JSON.stringify(hdrLeak));
        // A long identity at 1024px: it keeps its room and nothing overflows.
        await Emulation.setDeviceMetricsOverride({ width: 1024, height: 900, deviceScaleFactor: 1, mobile: false });
        await evalInPage(`window._coralHandleWsMessage({ type: 'coral_diff', changed: [ { name: 'coral-go', agent_type: 'claude', session_id: 'sid-g', display_name: 'Release Wrangler With A Long Name', repo_name: 'cdknorow/coral', branch: 'feature/agent-list-compact-with-a-really-long-branch-name-for-narrow-headers' } ] }); true`);
        await nextFrame();
        const narrow = await evalInPage(`(() => { const hdr = document.querySelector('#live-session-view .terminal-header'); const label = document.getElementById('terminal-header-label'); const actions = hdr.querySelector('.terminal-header-actions'); const hr = hdr.getBoundingClientRect(), ar = actions.getBoundingClientRect();
            const w = sel => { const e = hdr.querySelector(sel); return e ? Math.round(e.getBoundingClientRect().width) : null; };
            return { hdrW: hr.width, labelW: label.getBoundingClientRect().width, parts: { left: w('.terminal-header-left'), actions: w('.terminal-header-actions'), folder: w('.terminal-folder'), branch: w('.terminal-branch') }, overflow: hdr.scrollWidth - hdr.clientWidth, actionsInside: ar.right <= hr.right + 1 && ar.left >= hr.left - 1 }; })()`);
        check('1024px: identity keeps >= 120px (or its full width) and the header/actions do not overflow', (narrow.labelW >= 120 || narrow.labelW >= narrow.hdrW * 0.4) && narrow.overflow <= 1 && narrow.actionsInside, JSON.stringify(narrow));
        await Emulation.setDeviceMetricsOverride({ width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
        await until(`innerWidth === 1440`, 'the desktop viewport');
        // restore the fixture: the 1024px probe renamed sid-g, which must not leak into later identity checks
        await setFixture(SESSIONS);
        await nextFrame();
        check('placeholder uses board_job_title', /^Message Release Wrangler,/.test(hdrG.ph), hdrG.ph);
        // auto_name outranks board_job_title.
        await evalInPage(`window._coralHandleWsMessage({ type: 'coral_diff', changed: [ { name: 'coral-go', agent_type: 'claude', session_id: 'sid-g', auto_name: 'Ship Bot' } ] }); true`);
        await nextFrame();
        const rowG = await evalInPage(`(() => { const li = document.querySelector('#live-sessions-list [data-session-id="sid-g"]'); return { label: li.querySelector('.session-label').textContent.trim(), aria: li.getAttribute('aria-label'), header: document.getElementById('session-name').textContent }; })()`);
        check('auto_name beats board_job_title', rowG.label === 'Ship Bot' && /^Ship Bot, /.test(rowG.aria || '') && rowG.header === 'Ship Bot', JSON.stringify(rowG));
        await setFixture(SESSIONS);

        // Header follows a named session too.
        await evalInPage(`window.selectLiveSession('other-proj', 'claude', 'sid-e'); true`);
        await selected('sid-e');
        check('header uses display_name when present',
            await evalInPage(`document.getElementById('session-name').textContent`) === 'Zed');

        // Row with no identity at all resolves to "Agent" in the header.
        await evalInPage(`window.selectLiveSession('coral-go', 'claude', 'sid-c'); true`);
        await selected('sid-c');
        const bare = await evalInPage(`(() => ({ name: document.getElementById('session-name').textContent, ph: document.getElementById('command-input').placeholder }))()`);
        check('header falls back to "Agent" with no identity', bare.name === 'coral-go', bare.name);
        check('placeholder falls back to "Agent"', /^Message coral-go,/.test(bare.ph), bare.ph);

        // Clicking a high-context agent's row must not send anything: the context is informational only
        // (the row's context pill moved to the agent's page with #9686; the click selects the session like any other click on the row).
        await evalInPage(`window.__sendCalls = []; true`);
        await evalInPage(`document.querySelector('#live-sessions-list [data-session-id="sid-a"]').click(); true`);
        await sleep(200); // sleep-ok: nothing may be sent within this window
        const calls = await evalInPage(`window.__sendCalls`);
        await evalInPage(`window.__sendCalls = null; true`);
        check('clicking a high-context row sends no /send request', calls.length === 0, JSON.stringify(calls));
        const toast = await evalInPage(`Array.from(document.querySelectorAll('.toast')).map(t => t.textContent).join(' | ')`);
        check('clicking a high-context row shows no compact toast', !/compact/i.test(toast), toast);

        // ── Top nav copy: "Tokens" tab is labelled "Analytics" (id/route/view unchanged) ──
        const navBefore = await evalInPage(`(() => {
            const tabs = Array.from(document.querySelectorAll('.top-nav-tabs .top-nav-tab'));
            const t = document.getElementById('nav-tab-tokens');
            return { label: t ? t.textContent.trim() : null, title: t ? t.getAttribute('title') : null, action: t ? t.getAttribute('data-on-click') + ' ' + t.dataset.arg : null,
                     tokensLabels: tabs.filter(b => b.textContent.trim() === 'Tokens').length, count: tabs.length };
        })()`);
        check('top nav tab reads "Analytics"', navBefore.label === 'Analytics', JSON.stringify(navBefore));
        check('no top-nav tab is still labelled "Tokens"', navBefore.tokensLabels === 0, `${navBefore.tokensLabels}`);
        check('Analytics tab keeps its id, handler and a descriptive title', navBefore.action === 'm-switch-nav-tab tokens' && /^Analytics/.test(navBefore.title || ''), JSON.stringify(navBefore));
        await evalInPage(`document.getElementById('nav-tab-tokens').click(); true`);
        await until(`document.querySelector('.top-nav-tab.active')?.id === 'nav-tab-tokens' && getComputedStyle(document.getElementById('cost-dashboard-view')).display !== 'none' && !!document.querySelector('#cost-dashboard-view h2')`, 'the Analytics view');
        const navAfter = await evalInPage(`(() => ({
            active: document.querySelector('.top-nav-tab.active')?.id,
            viewShown: getComputedStyle(document.getElementById('cost-dashboard-view')).display !== 'none',
            heading: (document.querySelector('#cost-dashboard-view h2') || {}).textContent || null,
            fullWidth: document.querySelector('.layout').classList.contains('sidebar-hidden'),
        }))()`);
        check('clicking Analytics activates the same tab id', navAfter.active === 'nav-tab-tokens', navAfter.active);
        check('clicking Analytics opens the same token-usage view: Overview, with the shared sidebar beside it (#7473)', navAfter.viewShown && navAfter.heading === 'Overview' && !navAfter.fullWidth, JSON.stringify(navAfter));
        await evalInPage(`window.switchNavTab('agents'); true`);
        await until(`document.querySelector('.top-nav-tab.active')?.id === 'nav-tab-agents'`, 'the Agents tab');
        check('switching back restores the Agents tab', await evalInPage(`document.querySelector('.top-nav-tab.active')?.id`) === 'nav-tab-agents');

        // ── 390px mobile: an agent card is one line (#9686): the dot, the name and at most one chip; no banner, no meta row ──
        await Emulation.setDeviceMetricsOverride({ width: 390, height: 844, deviceScaleFactor: 2, mobile: false });
        await evalInPage(`window.dispatchEvent(new Event('resize')); true`);
        await until(`innerWidth === 390`, 'the 390px viewport');
        await nextFrame();
        await setFixture(SESSIONS); // re-render -> syncMobileAgentList() clones into #mobile-session-list
        await evalInPage(`const al = document.getElementById('mobile-agent-list'); if (al) al.style.display = 'flex'; true`);
        await until(`!!document.querySelector('#mobile-session-list [data-session-id="sid-c"]')`, 'the mobile clone list');
        const mobile = await evalInPage(`(() => {
            const list = document.getElementById('mobile-session-list');
            if (!list) return { list: false };
            const li = list.querySelector('[data-session-id="sid-c"]');
            const chips = [...li.querySelectorAll('.chip')].filter(c => c.getClientRects().length > 0).map(c => c.textContent.trim()), st = li.querySelector('.session-status-line');
            return { list: true, status: st && st.getClientRects().length > 0 ? st.textContent.trim() : null, height: Math.round(li.getBoundingClientRect().height), chips, extra: [...li.querySelectorAll('.session-goal, .session-goal-empty, .session-mobile-banner-row, .session-mobile-meta, .session-ctx-pill')].map(e => e.className), viewport: innerWidth,
                     over: list.scrollWidth - list.clientWidth };
        })()`);
        check('mobile clone list rendered at 390px', mobile.list && mobile.viewport === 390, JSON.stringify(mobile));
        check('mobile row is the phone card, 76 to 140 px (the name, a preview of at most two lines and the task line: the cards the Operator approved in task #24650, built in task #24652; mock v2 of #22105 was a 48 px row), nothing sideways', mobile.height >= 76 && mobile.height <= 140 && mobile.over <= 1, JSON.stringify(mobile));
        check('mobile card: a Check terminal agent draws no status line and no chip (agent sidebar v2, task #22105: the mark says the state), and no goal, banner, meta or context pill', mobile.chips.length === 0 && mobile.status === null && mobile.extra.length === 0, JSON.stringify(mobile));
        // Back to desktop; the desktop rules must still hide the mobile rows.
        await Emulation.setDeviceMetricsOverride({ width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
        await evalInPage(`window.dispatchEvent(new Event('resize')); true`);
        await setFixture(SESSIONS);
    } finally {
        await guard.restore().catch(e => console.error('settings restore: ' + (e && e.message)));
        await client.close();
    }
}

run().then(() => {
    const failed = results.filter(r => r.verdict === 'FAIL');
    console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
    process.exit(failed.length ? 1 : 0);
}).catch(err => {
    console.error('HARNESS ERROR:', err);
    process.exit(2);
});
