// Choosing an agent, step by step (#4653): selectLiveSession (sessions.js) is a 275-line function that stops the last agent's refreshers, builds the current session, redraws the header, the composer,
// the tabs and the lists, attaches the terminal or the chat and starts every loader. Splitting it must change nothing. This selects agents in every situation (awake, sleeping, on a board with each saved
// tab, off a board, a terminal agent, on a remote server of a hub, in chat or terminal view, after another agent with a draft in the box, from a team's view that agrees or declines to leave) and
// records after each: the current session, the header, the composer, the panes and tabs, the quick actions, the sidebar's active row, the page's address, and what was fetched and which sockets
// were opened. Compared with fixtures/select_session_trace.json (sha256 per scenario, with the readable lines). CORAL_UPDATE_GOLDEN=1 rewrites it. Drives Chrome over CDP through agent_view_harness.js.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;
const GOLDEN = path.join(__dirname, 'fixtures', 'select_session_trace.json');
const sha = t => require('node:crypto').createHash('sha256').update(t).digest('hex');
const { coralReady, waitStable } = require('./helpers/wait');
const want = JSON.parse(fs.readFileSync(GOLDEN, 'utf8'));

// Page-level readers that run on their own timers, not because a session was selected: the Hub indicator's poll, the Inbox's local Live links read (#21030) and the auto-wake check (6 s after the page opens). On a slow runner their
// timers land inside a traced step (v2.1.11 gate: GET /api/live/links), on a fast one they land between steps, so the trace leaves them out. Every other request, new ones included, still changes the pinned trace.
const BACKGROUND = ['GET /api/cloud/status', 'GET /api/live/links', 'GET /api/system/auto-wake', 'GET /api/team-artifacts?limit&muted&tag&team&versions&waiting'];
// The files panel follows the session feed on its own timer (changed_files.js followChangedFiles: a changed-file count moved, then a POST .../files/refresh after FOLLOW_DELAY_MS). On a slow shared runner that timer lands
// inside whichever step is being traced (v2.1.29 gate, epoch part 3/9), on a fast one it does not: it is the page's own follow, like the readers above, not what selecting an agent starts. A selection's own read of the list
// (GET .../files) stays in the trace.
// The team list's Needs you count (inbox_sidebar.js refreshTeamNeedsCount)
// runs after the list draws. Ignore only its exact normalized GET/query shape,
// not all artifact requests. Per-session/board reads and new requests stay pinned.
const FOLLOW = String(/^POST \/api\/sessions\/live\/[^/]+\/files\/refresh(\?|$)/);
// The one-second live-history poll asks only for messages after the held page.
// It is not selection's first-page read (which has limit, offset and trim).
// Keep it when the golden explicitly requires it (draft / cached-page steps).
const CHAT_FOLLOW = String(/^GET (?:\/api\/remote\/[^/]+)?\/api\/sessions\/live\/[^/]+\/chat\?after&agent_type&session_id(?:&working_directory)?$/);
const RECORD = `(() => {
    window.__seen = { fetches: [], sockets: [], nativeResizes: [], pending: 0 };
    window.__traceExpected = [];
    window.__traceRelevant = f => !${JSON.stringify(BACKGROUND)}.includes(f) && !${FOLLOW}.test(f) && (!${CHAT_FOLLOW}.test(f) || window.__traceExpected.includes(f));
    const realFetch = window.fetch;
    window.fetch = function (u, o) {
        let tracked = false;
        try { const url = new URL(String(u), location.href), key = ((o && o.method) || 'GET').toUpperCase() + ' ' + url.pathname + (url.search ? '?' + [...url.searchParams.keys()].sort().join('&') : ''); window.__seen.fetches.push(key); tracked = window.__traceRelevant(key); } catch (e) {}
        if (tracked) window.__seen.pending++;
        try { return Promise.resolve(realFetch.apply(this, arguments)).finally(() => { if (tracked) window.__seen.pending--; }); }
        catch (e) { if (tracked) window.__seen.pending--; throw e; }
    };
    // Observe native sends at the fixture boundary, alongside HTTP sends.
    window.__traceNativeSend = (ws, data, forward) => {
        const result = forward();
        try { const m = JSON.parse(data), url = new URL(ws.url, location.href); if (m.type === 'terminal_resize' && url.pathname.includes('/ws/terminal/') && Number.isInteger(m.cols) && Number.isInteger(m.rows) && m.cols > 0 && m.rows > 0) window.__seen.nativeResizes.push({ request: 'POST ' + url.pathname.replace('/ws/terminal/', '/api/sessions/live/') + '/resize', cols: m.cols, rows: m.rows }); } catch (e) {}
        return result;
    };
    window.__traceHas = f => window.__seen.fetches.includes(f) || window.__seen.nativeResizes.some(m => { const t = window.__traceTerminal?.getTerminal(); return m.request === f && t && m.cols === t.cols && m.rows === t.rows; });
    const RealWS = window.WebSocket;
    // Harness agents have fake session IDs. Give their terminal a live socket
    // fixture, rather than a real server refusal that closes before ownership
    // can send its size. The app still has to emit every resize itself.
    class TerminalSocket extends EventTarget {
        constructor(url) { super(); this.url = String(url); this.readyState = 0; queueMicrotask(() => { if (this.readyState !== 0) return; this.readyState = 1; const e = new Event('open'); this.onopen?.(e); this.dispatchEvent(e); }); }
        send(data) { if (this.readyState !== 1) throw new Error('terminal fixture is not open'); return window.__traceNativeSend(this, data, () => {}); }
        close() { this.readyState = 3; }
    }
    window.WebSocket = function (u, p) { const url = new URL(String(u), location.href); window.__seen.sockets.push(url.pathname); return url.pathname.includes('/ws/terminal/') ? new TerminalSocket(url.href) : new RealWS(u, p); };
    window.WebSocket.prototype = RealWS.prototype; Object.assign(window.WebSocket, { CONNECTING: 0, OPEN: 1, CLOSING: 2, CLOSED: 3 });
})()`;

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install, sleep } = await connect();
    const trace = {}, rawTrace = {};
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        await Emulation.setDeviceMetricsOverride({ width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
        const SNAP = `(() => {
            const g = id => document.getElementById(id);
            const a = (el, ...k) => el ? Object.fromEntries(k.map(n => [n, n === 'text' ? el.textContent.replace(/\\\\s+/g, ' ').trim() : n === 'class' ? el.className : n === 'display' ? el.style.display : n === 'hidden' ? el.hidden : el.getAttribute(n)])) : null;
            const cs = T.state.currentSession;
            return {
                session: cs ? Object.fromEntries(Object.entries(cs).sort()) : null,
                name: a(g('session-name'), 'text'), termLabel: a(g('terminal-header-label'), 'text'), badge: a(g('session-type-badge'), 'text', 'class'),
                openLink: a(g('terminal-open-window-link'), 'href', 'hidden'),
                composer: g('command-input') ? { placeholder: g('command-input').placeholder, value: g('command-input').value, disabled: g('command-input').disabled } : null,
                capture: a(g('capture-wrapper'), 'class'), paneCapture: a(g('pane-capture'), 'display'), xterm: a(g('xterm-container'), 'display'), summary: a(g('session-summary'), 'display'),
                boardTab: a(g('agentic-tab-board'), 'display'), tabTop: localStorage.getItem('coral-agentic-tab-top'),
                activeTab: [...document.querySelectorAll('#agentic-state [role=tab][aria-selected=true], #agentic-state .agentic-tab.active')].map(e => e.id).join(','),
                quick: g('quick-actions') ? g('quick-actions').textContent.replace(/\\\\s+/g, ' ').trim() : null,
                sidebarActive: [...document.querySelectorAll('#live-sessions-list .session-group-item.active')].map(e => e.dataset.sessionId).join(','),
                view: [...document.querySelectorAll('.view, [id$="-view"]')].filter(e => e.style.display && e.style.display !== 'none' && getComputedStyle(e).display !== 'none').map(e => e.id).join(','),
                path: location.pathname,
                commands: JSON.stringify(T.state.currentCommands || null),
                tasks: [(T.state.currentAgentTasks || []).length, (T.state.currentBoardTasks || []).length, (T.state.currentAgentEvents || []).length],
                fetches: [...new Set(window.__seen.fetches)].filter(window.__traceRelevant).sort(), sockets: window.__seen.sockets.slice(),
            };
        })()`;
        const run = async (name, setup, calls) => {
            await Page.navigate({ url: BASE }); await Page.loadEventFired(); await install();
            await ev(RECORD);
            // These harness agents have no real PTY. Their failed sockets would
            // retry on a timer while a slow resize settles; reconnect is not
            // selection. Keep the initial socket assertion, suppress only retries.
            await ev(`import((window.__coralStatic || '/static/') + 'xterm_renderer.js').then(m => { m.terminalHooks.schedule = () => {}; window.__traceTerminal = m; return true; })`);
            await coralReady(ev, 'startup', 'liveList', 'settings');
            // Home's delayed New goal card reads the teams once (#13087), up to
            // 5 s after it is drawn. Finish that startup request before tracing
            // selections; otherwise its timer can land in the draft-only step.
            // Keep all per-step requests (and the golden) unchanged.
            await waitFor(`window.__seen.fetches.includes('GET /api/board/projects')`, 'Home goal card teams read', 10000);
            await ev(`localStorage.clear(); localStorage.setItem('coral-agentic-tab-prefs', '{"agent":{"order":[],"hidden":[]}}'); ${setup}; T.render.renderLiveSessions(T.state.liveSessions); true`);
            await sleep(300); // sleep-ok: the list and startup loads settle over frames; there is no completion event
            const steps = [], rawSteps = [];
            for (const [label, expr] of calls) {
                const scenario = name === 'again' ? 'awake agent, chat view' : name;
                const line = want.lines[scenario]?.[steps.length];
                assert.ok(line?.includes(' | fetches '), `${name} / ${label}: golden requests exist`);
                const expected = line.split(' | fetches ')[1].split(' ; ').filter(Boolean);
                await waitFor(`window.__seen.pending === 0`, `${name} / ${label}: previous requests complete`, 10000);
                await ev(`window.__seen.fetches.length = 0; window.__seen.sockets.length = 0; window.__seen.nativeResizes.length = 0; window.__traceExpected = ${JSON.stringify(expected)}; true`);
                const selectedAt = Date.now();
                await ev(`(async () => { ${expr} })()`);
                // #28099: the terminal's resize can start later than 900 ms under
                // load. Require every golden request before accepting a quiet
                // snapshot; missing required fetches still fail, never disappear.
                try {
                    await waitFor(`${JSON.stringify(expected)}.every(f => window.__traceRelevant(f) && window.__traceHas(f)) && window.__seen.pending === 0`, `${name} / ${label}: expected selection requests complete`, 10000);
                } catch (error) {
                    console.error('TRACE_WAIT_DIAG ' + JSON.stringify(await ev(`(async () => { const base = window.__coralStatic || '/static/', o = await import(base + 'ownership.js'), x = await import(base + 'xterm_renderer.js'), v = await import(base + 'vendor_loader.js'); return { missing: ${JSON.stringify(expected)}.filter(f => !window.__traceHas(f)), nativeResizes: window.__seen.nativeResizes, pending: window.__seen.pending, owner: o.isInteractiveOwner(), group: o.ownershipSessionId(), cols: x.getTerminalCols(), xtermReady: v.xtermReady(), fit: T.state.settings.fit_pane_width }; })()`)));
                    throw error;
                }
                // #28127: retain the old observation horizon on fast runners so
                // an extra request at 600 ms cannot escape a 300 ms snapshot.
                const s = await waitStable(ev, SNAP, `${name} / ${label}: selection snapshot`, 300, {
                    timeout: 10000, accept: () => Date.now() - selectedAt >= 900,
                });
                const nativeResizes = await ev(`window.__seen.nativeResizes.slice()`);
                rawSteps.push({ label, ...s, observedFetches: await ev(`window.__seen.fetches.slice()`), nativeResizes });
                // The legacy golden's POST /resize key represents size sync.
                // Canonicalize a proven native frame to that key for comparison
                // only; raw evidence retains actual fetches and native frames.
                s.fetches = [...new Set([...s.fetches, ...nativeResizes.map(m => m.request)])].sort();
                steps.push({ label, ...s });
            }
            trace[name] = steps; rawTrace[name] = rawSteps;
            assert.ok(steps.length && steps[0].session !== undefined, name);
        };
        const sel = (n, server = 'local', type = 'claude') => `await window.selectLiveSession(${JSON.stringify(n)}, ${JSON.stringify(type)}, ${JSON.stringify(n + '-id')}, ${JSON.stringify(server)});`;
        const add = (n, o = {}) => `window.__m.add(${JSON.stringify(n)}, 'M', 6, ${JSON.stringify({ sleeping: false, ...o })});`;
        await run('awake agent, chat view', `localStorage.setItem('coral-live-view-mode', 'chat'); ${add('a1')}`, [['select a1', sel('a1')]]);
        await run('awake agent, terminal view', `localStorage.setItem('coral-live-view-mode', 'terminal'); ${add('a1')}`, [['select a1', sel('a1')]]);
        await run('sleeping agent', `localStorage.setItem('coral-live-view-mode', 'terminal'); ${add('s1', { sleeping: true })}`, [['select s1', sel('s1')]]);
        await run('archived agent', `${add('r1', { archived: true })}`, [['select r1', sel('r1')]]);
        await run('terminal-type agent', `localStorage.setItem('coral-live-view-mode', 'chat'); ${add('t1', { agent_type: 'terminal' })}`, [['select t1', sel('t1', 'local', 'terminal')]]);
        await run('board agent, no saved tab', `${add('b1', { board_project: 'team-a' })}`, [['select b1', sel('b1')]]);
        await run('board agent, saved tab files', `localStorage.setItem('coral-agentic-tab-top', 'files'); ${add('b1', { board_project: 'team-a' })}`, [['select b1', sel('b1')]]);
        await run('no-board agent, saved tab board', `localStorage.setItem('coral-agentic-tab-top', 'board'); ${add('a1')}`, [['select a1', sel('a1')]]);
        await run('switching with a draft', `localStorage.setItem('coral-live-view-mode', 'chat'); ${add('a1')} ${add('a2', { board_project: 'team-a' })}`, [['select a1', sel('a1')], ['type a draft', `document.getElementById('command-input').value = 'half a thought';`], ['select a2', sel('a2')], ['back to a1', sel('a1')]]);
        await run('remote agent on a hub', `T.state.hub = true; T.state.servers = [{ id: 'local', label: 'here', status: 'online' }, { id: 'm1', label: 'box', status: 'online' }]; ${add('x1', { server: 'm1' })}`, [['select x1', sel('x1', 'm1')]]);
        await run('selection by id only', `${add('a1')}`, [['select a1 without a server', `await window.selectLiveSession('a1', 'claude', 'a1-id');`]]);
        await run('leaving a team view that agrees', `${add('a1')} T.state.selectedTeam = 'team-z'; window.exitTeamPage = async () => { T.state.selectedTeam = null; return true; };`, [['select a1', sel('a1')]]);
        await run('leaving a team view that declines', `${add('a1')} T.state.selectedTeam = 'team-z'; window.exitTeamPage = async () => false;`, [['select a1', sel('a1')]]);
        await run('three quick switches', `${add('a1')} ${add('a2')} ${add('a3')}`, [['select a1, a2, a3 without waiting', `window.selectLiveSession('a1', 'claude', 'a1-id', 'local'); window.selectLiveSession('a2', 'claude', 'a2-id', 'local'); await window.selectLiveSession('a3', 'claude', 'a3-id', 'local');`]]);
        // The same twice.
        const first = JSON.stringify(trace['awake agent, chat view']);
        await run('again', `localStorage.setItem('coral-live-view-mode', 'chat'); ${add('a1')}`, [['select a1', sel('a1')]]);
        const again = JSON.stringify(trace['again']), was = JSON.stringify(trace['awake agent, chat view']);
        const normalise = t => JSON.stringify(JSON.parse(t).map(s => ({ ...s, label: 'x' })));
        assert.equal(normalise(again), normalise(first), 'the same trace twice');
        delete trace['again']; delete rawTrace['again']; void was;
        if (process.env.CORAL_TRACE_EVIDENCE_DIR) {
            fs.mkdirSync(process.env.CORAL_TRACE_EVIDENCE_DIR, { recursive: true });
            fs.writeFileSync(path.join(process.env.CORAL_TRACE_EVIDENCE_DIR, 'select_session_trace.raw.json'), JSON.stringify(rawTrace, null, 1) + '\n');
        }
        const hashes = {}, lines = {};
        for (const [name, steps] of Object.entries(trace)) {
            hashes[name] = steps.map(s => ({ step: s.label, sha256: sha(JSON.stringify(s)) }));
            lines[name] = steps.map(s => `${s.label} | session ${s.session && s.session.name}/${s.session && s.session.server} | header ${s.name && s.name.text} / ${s.termLabel && s.termLabel.text} | composer ${s.composer && JSON.stringify(s.composer)} | path ${s.path} | tab ${s.activeTab} | sockets ${s.sockets.join(',')} | fetches ${s.fetches.join(' ; ')}`);
        }
        if (process.env.CORAL_UPDATE_GOLDEN) {
            fs.mkdirSync(path.dirname(GOLDEN), { recursive: true });
            fs.writeFileSync(GOLDEN, JSON.stringify({ about: 'what selectLiveSession did, scenario by scenario, for select_session_trace_browser.test.js: sha256 of each step (session, header, composer, panes, tabs, quick actions, address, fetches, sockets) and its readable line', hashes, lines }, null, 1) + '\n');
            console.log('golden written: ' + Object.keys(hashes).length + ' scenarios');
            return;
        }
        assert.deepEqual(Object.keys(hashes), Object.keys(want.hashes), 'the same scenarios');
        for (const k of Object.keys(want.hashes)) {
            hashes[k].forEach((h, i) => {
                if (h.sha256 !== want.hashes[k][i].sha256) assert.fail(`${k} / ${h.step}: changed.\n  now:  ${lines[k][i]}\n  was:  ${want.lines[k][i]}`);
            });
        }
        console.log(`PASS select session trace: ${Object.keys(want.hashes).length} scenarios identical`);
    } finally { await client.close(); }
})().catch(e => { console.error(e); process.exit(1); });
